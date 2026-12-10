const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    orderId: { type: String, required: true, trim: true, maxlength: 120 },
    plan: { type: String, enum: ['pro'], required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR', enum: ['INR'] },
    status: {
      type: String,
      enum: ['created', 'processing', 'paid', 'failed', 'cancelled', 'refunded'],
      default: 'created',
    },
    mode: { type: String, enum: ['live', 'mock'], required: true },
    paymentId: { type: String, default: null, maxlength: 120 },
    receipt: { type: String, default: null, maxlength: 120 },
    expiresAt: { type: Date, default: null },
    processingAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
    entitlementAppliedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

orderSchema.index({ orderId: 1 }, { unique: true });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ paymentId: 1 }, { sparse: true });

module.exports = mongoose.model('Order', orderSchema);
