const { isAlmamater, closedMessage } = require('../services/storePolicy');
const { supabaseAdmin } = require('../config/supabase');
const { db } = require('../db');
const { orders, order_items, payments, users, carts, cart_items } = require('../db/schema');
const { eq, and, desc, count, sql, isNull } = require('drizzle-orm');
const paymentService = require('../services/paymentService');
const emailService = require('../services/emailService');
const orderEmailService = require('../services/orderEmailService');
const { PAYMENT_EXPIRY_MS, ORDER_STATUS_TRANSITIONS, CONFIRM_DEADLINE_MS, ORDER_STEPS, PAYMENT_BANK, SALUT_FEES, isSalutActive } = require('../config/constants');
const {
  presentOrderDetail,
  presentOrderListItem,
  presentAdminOrder,
} = require('../presenters/orderPresenter');
const { composeShippingAddressLine } = require('../format');
const { checkSalutSem1Eligibility } = require('../services/claimRules');
const { buildOrderItemsPayload, buildCustomOrderItems } = require('../services/orderItemsPayload');

function generateOrderNumber() {
  const now = new Date();
  const year = now.getFullYear();
  const random = Math.floor(Math.random() * 90000) + 10000;
  return `UT-${year}-${random}`;
}

async function checkout(req, res) {
  const {
    // Legacy flat fields (kept for backward compat during migration)
    shippingName: bodyShippingName, shippingAddress: bodyShippingAddress,
    shippingCity: bodyShippingCity, shippingProvince, shippingPostal: bodyShippingPostal,
    shippingCountry, shippingPhone: bodyShippingPhone, notes,
    paymentMethod, paymentBank, customItems,
    // New structured Mandarin address fields (preferred)
    shipping_name, shipping_zh_road, shipping_zh_number, shipping_zh_floor,
    shipping_zh_city, shipping_zh_district, shipping_postal, shipping_phone,
  } = req.body;

  // Precedence: structured zh_* fields if present, else flat (back-compat)
  let shippingName, shippingAddress, shippingCity, shippingPostal, shippingPhone;
  if (shipping_zh_road || shipping_zh_city) {
    shippingName    = shipping_name;
    shippingAddress = composeShippingAddressLine({
      zh_road: shipping_zh_road,
      zh_number: shipping_zh_number,
      zh_floor: shipping_zh_floor,
    });
    shippingCity    = [shipping_zh_district, shipping_zh_city].filter(Boolean).join('');
    shippingPostal  = shipping_postal;
    shippingPhone   = shipping_phone;
  } else {
    shippingName    = bodyShippingName;
    shippingAddress = bodyShippingAddress;
    shippingCity    = bodyShippingCity;
    shippingPostal  = bodyShippingPostal;
    shippingPhone   = bodyShippingPhone;
  }

  // Validate required fields
  const required = { shippingName, shippingAddress, shippingCity, shippingProvince, shippingPostal, shippingPhone, paymentMethod };
  for (const [key, val] of Object.entries(required)) {
    if (!val) return res.status(400).json({ error: `${key} wajib diisi` });
  }

  const extras = Array.isArray(customItems) ? customItems : [];
  const requestedCodes = new Set();
  for (const ci of extras) {
    if (typeof ci?.moduleCode !== 'string' || !ci.moduleCode.trim()) {
      return res.status(400).json({ error: 'Kode modul wajib diisi untuk setiap item tambahan' });
    }
    if (typeof ci.moduleName !== 'string' || !ci.moduleName.trim()) {
      return res.status(400).json({ error: 'Nama modul wajib diisi' });
    }
    const code = ci.moduleCode.trim().toUpperCase();
    if (code.length > 30 || ci.moduleName.trim().length > 255 || requestedCodes.has(code)) {
      return res.status(400).json({ error: 'Periksa panjang kode, nama, atau kode modul yang berulang.' });
    }
    requestedCodes.add(code);
    ci.moduleCode = code;
    ci.moduleName = ci.moduleName.trim();
    ci.quantity = 1;
  }

  // Pre-check: read cart items for amount calculation
  const cart = await db.query.carts.findFirst({
    columns: { id: true },
    where: eq(carts.user_id, req.user.id),
  });

  if (!cart) return res.status(400).json({ error: 'Keranjang kosong' });

  const cartItems = await db.query.cart_items.findMany({
    columns: { quantity: true, price_snapshot: true, is_request: true, sku_id: true, variant_label: true, product_name_snapshot: true },
    where: eq(cart_items.cart_id, cart.id),
    with: {
      modules: { columns: { id: true, tbo_code: true, name: true, is_available: true } },
      product_skus: {
        columns: { id: true, price: true },
        with: { products: { columns: { id: true, name: true, category: true, claim_rule: true } } },
      },
    },
  });

  if (!cartItems || (cartItems.length === 0 && !extras.length)) {
    return res.status(400).json({ error: 'Keranjang kosong' });
  }

  if (cartItems.some(i => i.modules && requestedCodes.has(i.modules.tbo_code?.trim().toUpperCase()))) {
    return res.status(400).json({ error: 'Kode modul sudah ada di keranjang. Hapus permintaan yang sama.' });
  }

  // Re-validate eligibility for any claim-gated SKUs at checkout time.
  // A user could have been eligible at cart-add then had their semester bumped
  // or membership lapsed before pressing checkout.
  for (const i of cartItems) {
    const product = i.product_skus?.products;
    if (isAlmamater(product)) return res.status(409).json({ error: closedMessage });
    if (product?.claim_rule === 'salut_sem1_once') {
      const eligibility = await checkSalutSem1Eligibility(req.user.id, product.id);
      if (!eligibility.ok) {
        return res.status(eligibility.status).json({ error: eligibility.error });
      }
    }
  }

  const userRecord = await db.query.users.findFirst({
    columns: { is_salut: true, salut_approved_at: true },
    where: eq(users.id, req.user.id),
  });
  const isSalut  = (userRecord?.is_salut ?? false) && isSalutActive(userRecord?.salut_approved_at);
  const ongkir   = isSalut ? 0 : SALUT_FEES.ONGKIR;
  const boxFee   = isSalut ? 0 : SALUT_FEES.BOX;
  const adminFee = isSalut ? 0 : SALUT_FEES.ADMIN;

  const hasModules = cartItems.some(i => i.modules) || (Array.isArray(customItems) && customItems.length > 0);
  const subtotal = cartItems.reduce((sum, i) => sum + (i.modules ? 0 : Number(i.price_snapshot) * i.quantity), 0);
  const totalAmount = subtotal + ongkir + boxFee + adminFee;
  // The unique code exists so an incoming bank transfer can be matched to an
  // order. A free order — a SALUT member claiming the almet, with fees waived —
  // has nothing to transfer, and adding a code asked them to pay Rp 100-500 for
  // something free. The payment row itself stays: confirm_payment refuses to
  // advance an order without a pending one.
  const uniqueCode = !hasModules && totalAmount > 0 ? Math.floor(Math.random() * 500) + 100 : 0;
  const orderNumber = generateOrderNumber();

  // Call gateway
  let gatewayResult;
  try {
    gatewayResult = hasModules ? {
      gateway: 'manual', gatewayPaymentId: null, gatewayBillingNo: null,
      gatewayResponse: null, expiresAt: null,
    } : await paymentService.chargeGateway({
      orderNumber,
      amount: totalAmount,
      method: paymentMethod,
      bank: paymentBank,
      customerName: shippingName,
      customerPhone: shippingPhone,
    });
  } catch (err) {
    console.error('Payment gateway error:', err.message);
    gatewayResult = {
      gateway: 'manual',
      gatewayPaymentId: null,
      gatewayBillingNo: null,
      gatewayResponse: null,
      expiresAt: new Date(Date.now() + PAYMENT_EXPIRY_MS).toISOString(),
    };
  }

  const orderItemsPayload = buildOrderItemsPayload(cartItems);
  const allOrderItems = [...orderItemsPayload, ...buildCustomOrderItems(extras)];

  // Older carts may predate stock-independent requests. The RPC reads
  // cart_items directly, independently of the order payload.
  if (cartItems.some(i => i.modules && !i.is_request)) {
    await db.update(cart_items).set({ is_request: true }).where(and(
      eq(cart_items.cart_id, cart.id), sql`${cart_items.module_id} IS NOT NULL`,
      eq(cart_items.is_request, false),
    ));
  }

  // RPC stays on Supabase client (atomic transaction with multiple table writes)
  const { data: rpcData, error: rpcError } = await supabaseAdmin.rpc('checkout_order', {
    p_user_id:            req.user.id,
    p_order_number:       orderNumber,
    p_subtotal:           subtotal,
    p_shipping_cost:      ongkir,
    p_box_fee:            boxFee,
    p_admin_fee:          adminFee,
    p_is_salut_order:     isSalut,
    p_total_amount:       totalAmount,
    p_shipping_name:      shippingName,
    p_shipping_address:   shippingAddress,
    p_shipping_city:      shippingCity,
    p_shipping_province:  shippingProvince,
    p_shipping_postal:    shippingPostal,
    p_shipping_country:   shippingCountry || 'Taiwan',
    p_shipping_phone:     shippingPhone,
    p_notes:              notes || null,
    p_payment_gateway:    gatewayResult.gateway,
    p_payment_method:     paymentMethod,
    p_payment_bank:       paymentBank || null,
    p_payment_amount:     totalAmount + uniqueCode,
    p_unique_code:        uniqueCode,
    p_payment_expires_at: gatewayResult.expiresAt,
    p_gateway_payment_id: gatewayResult.gatewayPaymentId,
    p_gateway_billing_no: gatewayResult.gatewayBillingNo,
    p_gateway_response:   gatewayResult.gatewayResponse,
    p_order_items:        allOrderItems,
  });

  if (rpcError) {
    const status = rpcError.message.includes('tidak tersedia') ? 400 : 500;
    return res.status(status).json({ error: rpcError.message });
  }

  res.status(201).json({ order: rpcData.order, payment: rpcData.payment });

  orderEmailService.fetchOrderEmailPayload(rpcData.order.id)
    .then(p => p && emailService.sendOrderConfirmation(p))
    .catch((err) => console.error('[email] send failed:', err.message));
}

async function listOrders(req, res) {
  try {
    const data = await db.query.orders.findMany({
      columns: { id: true, order_number: true, status: true, total_amount: true, created_at: true },
      where: eq(orders.user_id, req.user.id),
      orderBy: desc(orders.created_at),
      with: {
        order_items: { columns: { id: true, sku_id: true } },
        payments: { columns: { status: true, amount: true } },
      },
    });
    res.json(data.map(presentOrderListItem));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function getOrder(req, res) {
  const { id } = req.params;
  try {
    const order = await db.query.orders.findFirst({
      where: and(eq(orders.id, id), eq(orders.user_id, req.user.id)),
      with: { order_items: true, payments: true },
    });

    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan' });

    // Payment display flags + bank details (controller-only — not in presenter)
    if (order.payments?.length) {
      const p = order.payments[0];
      p.show_payment_instructions = p.status === 'pending' && order.status === 'awaiting_payment';
      p.show_payment_deadline     = !!(p.expires_at && p.status === 'pending' && order.status !== 'pending');
      if (p.show_payment_instructions && !order.order_items?.some(item => !item.sku_id)) {
        p.bank_name    = PAYMENT_BANK.bank;
        p.bank_account = PAYMENT_BANK.account;
        p.bank_holder  = PAYMENT_BANK.holder;
      }
    }

    // Item display_status derivation (kept here — it's pre-presenter business logic)
    if (order.order_items?.length) {
      order.order_items = order.order_items.map(item => ({
        ...item,
        display_status:
          item.request_status === 'rejected'                          ? 'rejected'        :
          item.is_request && item.request_status === 'pending'        ? 'pending_request' :
          item.is_request && Number(item.unit_price) === 0            ? 'zero_price'      :
          'normal',
      }));
    }

    res.json(presentOrderDetail(order));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function rejectOrder(req, res) {
  const { id } = req.params;
  const order = await db.query.orders.findFirst({
    columns: { user_id: true }, where: eq(orders.id, id),
  });
  if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan' });
  return cancelPendingOrder(id, order.user_id, res);
}

async function cancelOrder(req, res) {
  return cancelPendingOrder(req.params.id, req.user.id, res);
}

async function cancelPendingOrder(id, ownerId, res) {
  // The RPC locks the order and updates its pending payment atomically.
  const { error } = await supabaseAdmin.rpc('cancel_order', {
    p_order_id: id,
    p_user_id: ownerId,
  });

  if (error) {
    const status = error.message.includes('tidak ditemukan') ? 404 : 400;
    return res.status(status).json({ error: error.message });
  }

  res.json({ message: 'Pesanan berhasil dibatalkan' });

  orderEmailService.fetchOrderEmailPayload(id)
    .then(p => p && emailService.sendOrderCancelled(p))
    .catch((err) => console.error('[email] send failed:', err.message));
}

// Shape shared by the admin list and the single-order refresh returned after a
// request item is resolved — they must match, or the refreshed row would come
// back missing fields the table renders.
const ADMIN_ORDER_SHAPE = {
  columns: {
    id: true, order_number: true, status: true, subtotal: true,
    shipping_cost: true, box_fee: true, admin_fee: true, is_salut_order: true,
    total_amount: true, created_at: true, shipping_name: true, shipping_phone: true,
  },
  with: {
    users: { columns: { name: true, nim: true } },
    payments: { columns: { status: true, amount: true, proof_path: true, invoice_path: true, proof_uploaded_at: true } },
    order_items: { columns: { id: true, module_code: true, module_name: true, quantity: true, unit_price: true, subtotal: true, is_request: true, request_status: true, sku_id: true, variant_label: true } },
  },
};

async function listAllOrders(req, res) {
  try {
    const data = await db.query.orders.findMany({
      ...ADMIN_ORDER_SHAPE,
      orderBy: desc(orders.created_at),
    });
    res.json(data.map(presentAdminOrder));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}


async function updateOrderStatus(req, res) {
  const { orderId } = req.params;
  const { status } = req.body;

  if (!status) return res.status(400).json({ error: 'status wajib diisi' });

  try {
    const order = await db.query.orders.findFirst({
      columns: { id: true, status: true },
      with: { order_items: { columns: { sku_id: true } } },
      where: eq(orders.id, orderId),
    });

    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan' });

    if (order.order_items?.some(item => !item.sku_id) && ['awaiting_payment', 'paid'].includes(status)) {
      return res.status(400).json({ error: 'Gunakan konfirmasi billing atau verifikasi bukti pembayaran modul.' });
    }
    const allowed = ORDER_STATUS_TRANSITIONS[order.status] || [];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: `Tidak dapat mengubah status dari "${order.status}" ke "${status}"` });
    }

    const extra = status === 'shipped' ? { shipped_at: new Date() } : {};

    const [updated] = await db.update(orders)
      .set({ status, updated_at: new Date(), ...extra })
      .where(and(eq(orders.id, orderId), eq(orders.status, order.status)))
      .returning({ id: orders.id });

    if (!updated) return res.status(409).json({ error: 'Status pesanan telah berubah, silakan refresh' });

    if (status === 'paid' || status === 'processing' || status === 'shipped') {
      await orderEmailService.sendStatusEmail(orderId, status);
    }

    res.json({ message: 'Status pesanan berhasil diperbarui', status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function confirmKarunika(req, res) {
  const { orderId } = req.params;

  try {
    // Only merchandise can still require manual resolution.
    const [{ pending }] = await db
      .select({ pending: count() })
      .from(order_items)
      .where(and(
        eq(order_items.order_id, orderId),
        sql`${order_items.sku_id} IS NOT NULL`,
        eq(order_items.is_request, true),
        eq(order_items.request_status, 'pending'),
      ));

    if (Number(pending) > 0) {
      return res.status(400).json({
        error: 'Selesaikan semua permintaan terlebih dahulu (setujui atau tolak) sebelum konfirmasi',
      });
    }

    const moduleItem = await db.query.order_items.findFirst({
      columns: { id: true },
      where: and(eq(order_items.order_id, orderId), isNull(order_items.sku_id)),
    });
    const newExpiresAt = new Date(Date.now() + PAYMENT_EXPIRY_MS);

    const [updated] = await db.update(orders)
      .set({ status: 'awaiting_payment', updated_at: new Date() })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'pending')))
      .returning({ id: orders.id });

    if (!updated) {
      return res.status(400).json({ error: 'Pesanan tidak ditemukan atau bukan dalam status pending' });
    }

    if (moduleItem) {
      // Close outstanding legacy module requests together when billing is sent.
      await db.update(order_items).set({ request_status: 'approved' }).where(and(
        eq(order_items.order_id, orderId), isNull(order_items.sku_id),
        eq(order_items.request_status, 'pending'),
      ));
      return res.json({ message: 'Billing telah disampaikan. Mahasiswa dapat mengunggah bukti pembayaran.', status: 'awaiting_payment' });
    }
    // Reset payment expiry
    try {
      await db.update(payments)
        .set({ expires_at: newExpiresAt })
        .where(and(eq(payments.order_id, orderId), eq(payments.status, 'pending')));
    } catch (e) {
      console.error('[confirmKarunika] Failed to reset payment expiry:', e.message);
    }

    try {
      const payload = await orderEmailService.fetchOrderEmailPayload(orderId);
      if (payload) {
        await emailService.sendPaymentRequest({ ...payload, bank: 'BCA', account: '2950211345', expiresAt: newExpiresAt.toISOString() });
      }
    } catch (emailErr) {
      console.error('[Email] Failed to send payment request email:', emailErr.message);
    }

    res.json({ message: 'Stok Karunika dikonfirmasi, email pembayaran dikirim ke pelanggan', status: 'awaiting_payment' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function confirmDelivery(req, res) {
  const { id } = req.params;

  try {
    const [updated] = await db.update(orders)
      .set({ status: 'delivered', updated_at: new Date() })
      .where(and(
        eq(orders.id, id),
        eq(orders.user_id, req.user.id),
        eq(orders.status, 'shipped'),
      ))
      .returning({ id: orders.id });

    if (!updated) {
      return res.status(400).json({ error: 'Pesanan tidak ditemukan atau belum dalam status dikirim' });
    }

    res.json({ message: 'Penerimaan dikonfirmasi' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function updateRequestItemStatus(req, res) {
  const { orderId, itemId } = req.params;
  const { status, unit_price } = req.body;

  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'Status harus approved atau rejected' });
  }

  if (status === 'approved' && unit_price !== undefined) {
    if (typeof unit_price !== 'number' || unit_price <= 0) {
      return res.status(400).json({ error: 'Harga harus berupa angka positif' });
    }
  }

  try {
    const existingItem = await db.query.order_items.findFirst({
      columns: { id: true, quantity: true, unit_price: true, is_request: true, sku_id: true },
      where: and(eq(order_items.id, itemId), eq(order_items.order_id, orderId)),
    });

    if (!existingItem) return res.status(404).json({ error: 'Item tidak ditemukan' });

    if (status === 'approved' && !existingItem.is_request) {
      return res.status(400).json({ error: 'Hanya item permintaan yang bisa disetujui' });
    }

    if (status === 'approved' && existingItem.sku_id && existingItem.is_request && Number(existingItem.unit_price) === 0 && unit_price === undefined) {
      return res.status(400).json({ error: 'Masukkan harga untuk item ini sebelum menyetujui' });
    }

    // Guard: must run BEFORE the update so we can return an error without a rollback.
    // Uses IS DISTINCT FROM to correctly include items with NULL request_status (non-request modules).
    // remaining <= 1 means this item is the last non-rejected one; rejecting it would empty the order.
    if (status === 'rejected') {
      const [{ remaining }] = await db
        .select({ remaining: count() })
        .from(order_items)
        .where(and(
          eq(order_items.order_id, orderId),
          sql`request_status IS DISTINCT FROM 'rejected'`,
        ));
      if (Number(remaining) <= 1) {
        return res.status(400).json({
          error: 'Tidak dapat menolak semua item — batalkan pesanan jika tidak ada yang bisa dipenuhi',
        });
      }
    }

    const updatePayload = { request_status: status };
    if (existingItem.sku_id && status === 'approved' && unit_price !== undefined) {
      updatePayload.unit_price = unit_price;
      updatePayload.subtotal   = unit_price * existingItem.quantity;
    }

    const [item] = await db.update(order_items)
      .set(updatePayload)
      .where(and(eq(order_items.id, itemId), eq(order_items.order_id, orderId)))
      .returning({ id: order_items.id, subtotal: order_items.subtotal });

    if (!item) return res.status(404).json({ error: 'Item tidak ditemukan' });

    const needsRecalc = status === 'rejected' || updatePayload.unit_price !== undefined;
    if (needsRecalc) {

      // Atomic: recalculate subtotal and total_amount in a single UPDATE so
      // concurrent admin approvals on the same order don't produce stale totals.
      await db.execute(sql`
        UPDATE orders
        SET
          subtotal     = (
            SELECT COALESCE(SUM(oi.subtotal), 0)
            FROM order_items oi
            WHERE oi.order_id = ${orderId} AND oi.request_status IS DISTINCT FROM 'rejected'
          ),
          total_amount = (
            SELECT COALESCE(SUM(oi.subtotal), 0)
            FROM order_items oi
            WHERE oi.order_id = ${orderId} AND oi.request_status IS DISTINCT FROM 'rejected'
          ) + shipping_cost + box_fee + admin_fee,
          updated_at   = NOW()
        WHERE id = ${orderId}
      `);

      // Keep pending payment amount in sync.
      await db.execute(sql`
        UPDATE payments p
        SET amount = o.total_amount + COALESCE(p.unique_code, 0)
        FROM orders o
        WHERE p.order_id = ${orderId}
          AND p.order_id = o.id
          AND p.status = 'pending'
      `);
    }

    // Return the whole order: approving an item rewrites the order subtotal,
    // total_amount and the pending payment amount, so an admin UI that patched
    // only the item row would show a total contradicting the items beneath it.
    const refreshed = await db.query.orders.findFirst({
      ...ADMIN_ORDER_SHAPE,
      where: eq(orders.id, orderId),
    });

    res.json({
      message: 'Status permintaan berhasil diperbarui',
      status,
      order: refreshed ? presentAdminOrder(refreshed) : null,
    });

    // Send resolution email if no pending requests remain
    (async () => {
      try {
        const [{ remaining }] = await db
          .select({ remaining: count() })
          .from(order_items)
          .where(and(
            eq(order_items.order_id, orderId),
            eq(order_items.is_request, true),
            eq(order_items.request_status, 'pending'),
          ));

        if (Number(remaining) !== 0) return;

        const [allReqItems, orderRow] = await Promise.all([
          db.select({ module_name: order_items.module_name, request_status: order_items.request_status })
            .from(order_items)
            .where(and(eq(order_items.order_id, orderId), eq(order_items.is_request, true))),
          db.query.orders.findFirst({
            columns: { order_number: true, user_id: true },
            where: eq(orders.id, orderId),
          }),
        ]);

        if (!orderRow) return;

        const userRow = await db.query.users.findFirst({
          columns: { email: true, name: true },
          where: eq(users.id, orderRow.user_id),
        });
        if (!userRow) return;

        emailService.sendRequestItemsResolved({
          email: userRow.email,
          name: userRow.name,
          orderNumber: orderRow.order_number,
          approved: allReqItems.filter(i => i.request_status === 'approved').map(i => i.module_name),
          rejected: allReqItems.filter(i => i.request_status === 'rejected').map(i => i.module_name),
        }).catch((err) => console.error('[email] send failed:', err.message));
      } catch (_) { /* noop */ }
    })();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

module.exports = { checkout, listOrders, getOrder, cancelOrder, rejectOrder, listAllOrders, updateOrderStatus, confirmKarunika, confirmDelivery, updateRequestItemStatus };
