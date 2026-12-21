'use strict';

/**
 * Map cart rows onto the `p_order_items` payload the checkout_order RPC expects.
 *
 * The cart flag bypasses the stock check in checkout_order. The order flag
 * would require individual approvals, so submit books as normal billing lines.
 */
function buildOrderItemsPayload(cartItems) {
  return (cartItems || []).map((i) => {
    const unitPrice = i.modules ? 0 : Number(i.price_snapshot) || 0;
    const base = {
      quantity: i.quantity,
      unit_price: unitPrice,
      subtotal: unitPrice * i.quantity,
    };

    if (i.modules) {
      return {
        ...base,
        module_id: i.modules.id,
        module_code: i.modules.tbo_code,
        module_name: i.modules.name,
        is_request: false,
      };
    }

    return {
      ...base,
      module_id: null,
      module_code: null,
      module_name: i.product_name_snapshot,
      is_request: Boolean(i.is_request),
      sku_id: i.sku_id,
      variant_label: i.variant_label,
    };
  });
}

/**
 * Free-text items a student types in at checkout ("modul tidak ada di katalog").
 * Include these in the same recap as catalogue books.
 */
function buildCustomOrderItems(customItems) {
  return (customItems || []).map((ci) => {
    const code = ci.moduleCode.trim().slice(0, 30);
    return {
      module_id: null,
      module_code: code,
      module_name: ci.moduleName?.trim() || code,
      quantity: Math.max(1, parseInt(ci.quantity) || 1),
      unit_price: 0,
      subtotal: 0,
      is_request: false,
    };
  });
}

module.exports = { buildOrderItemsPayload, buildCustomOrderItems };
