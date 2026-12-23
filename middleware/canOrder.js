const { supabaseAdmin } = require('../config/supabase');
const { isSalutActive } = require('../config/constants');
const { asyncHandler } = require('../utils/asyncHandler');

// Read the current profile on every new order or cart addition, including
// manual-only checkouts. Historical orders and payments use their own routes.
module.exports = asyncHandler(async (req, res, next) => {
  const { data, error } = await supabaseAdmin.from('users')
    .select('role,salut_approved_at').eq('id', req.user.id).single();
  if (error || !data || (data.role !== 'admin' && !isSalutActive(data.salut_approved_at))) {
    return res.status(403).json({ error: 'Pemesanan hanya untuk anggota SALUT aktif dan admin.' });
  }
  next();
});
