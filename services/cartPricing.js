'use strict';

function deriveModuleCartEntry(mod) {
  return { priceSnapshot: 0, isRequest: !mod?.is_available };
}

module.exports = { deriveModuleCartEntry };
