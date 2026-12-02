import mongoose from 'mongoose';

// ─── Sub-types ─────────────────────────────────────────────────────────────────

export interface IAddressObj {
  name?: string;
  company?: string;
  street1?: string;
  street2?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
  phone?: string;
}

export interface ICustomerSnapshot {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
}

export interface ILineItem {
  title: string;
  variantTitle?: string;
  sku?: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  productImageUrl?: string;
}

// ─── Legacy item (kept for backward-compat with pre-webhook orders) ─────────────

export interface IOrderItem {
  product: mongoose.Types.ObjectId;
  quantity: number;
  price: number;
  /** Selected variant (_id of product.variants[]) — resolved server-side (M-11) */
  variant?: mongoose.Types.ObjectId | null;
  /** legacy, read-only: from the retired TagadaPay checkout */
  tagadaVariantId?: string;
  sku?: string;
  title?: string;
  variantTitle?: string;
}

export interface ISideEffectError {
  step: string;
  message: string;
  at: Date;
}

export interface IOversell {
  product?: mongoose.Types.ObjectId;
  variant?: mongoose.Types.ObjectId | null;
  sku?: string;
  quantity: number;
  at: Date;
}

// ─── Attribution ───────────────────────────────────────────────────────────────

export interface IAttributionTouch {
  source?: string;
  channel?: string;
  sourceDomain?: string;
  referrerUrl?: string;
  landingPage?: string;

  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  utmId?: string;

  gclid?: string;
  fbclid?: string;
  ttclid?: string;
  msclkid?: string;

  sessionId?: string;
  capturedAt?: Date;
}

// ─── Main Order interface ──────────────────────────────────────────────────────

export interface IOrder extends mongoose.Document {
  // ── Identifiers ──────────────────────────────────────────────────────────────
  orderNumber?: string;             // SOL-00042
  /** legacy, read-only: from the retired TagadaPay checkout */
  tagadaOrderId?: string;
  /** legacy, read-only: from the retired TagadaPay checkout */
  tagadaSessionId?: string;

  // ── Customer ─────────────────────────────────────────────────────────────────
  customer?: ICustomerSnapshot;
  /** @deprecated use customer.email */
  customerEmail?: string;
  /** @deprecated use customer.firstName + customer.lastName */
  customerName?: string;
  /** @deprecated use user ref */
  user?: mongoose.Types.ObjectId;

  // ── Addresses ─────────────────────────────────────────────────────────────────
  shippingAddressObj?: IAddressObj;
  billingAddressObj?: IAddressObj;
  /** @deprecated use shippingAddressObj */
  shippingAddress?: string;

  // ── Line Items ───────────────────────────────────────────────────────────────
  /** Display lines. Legacy TagadaPay orders may have ONLY these (no products[]); new orders use products[]. */
  lineItems?: ILineItem[];
  /** @deprecated use lineItems */
  products?: IOrderItem[];

  // ── Totals ───────────────────────────────────────────────────────────────────
  subtotal?: number;
  shippingAmount?: number;
  taxAmount?: number;
  discountAmount?: number;
  couponCode?: string;
  grandTotal?: number;
  /** @deprecated use grandTotal */
  totalAmount?: number;
  currency: string;

  // ── Shipping / Delivery ───────────────────────────────────────────────────────
  shippingMethodName?: string;
  shippingMethodCode?: string;
  deliveryStatus?: 'pending' | 'tracking_added' | 'in_transit' | 'delivered';

  // ── Status ───────────────────────────────────────────────────────────────────
  status: 'pending' | 'processing' | 'shipped' | 'delivered' | 'cancelled';
  fulfilmentStatus: 'unfulfilled' | 'fulfilled' | 'partial';
  /** 'tagada' = legacy card order from the retired TagadaPay checkout (kept so old orders still validate) */
  paymentMethod?: 'tagada' | 'payid' | 'bank_transfer' | 'international_bank_transfer' | 'manual_offline';
  paymentStatus: 'pending' | 'paid' | 'failed' | 'cancelled' | 'partially_refunded' | 'refunded';
  /** 'shopify_import' = historical order imported from the old Shopify store (scripts/importShopifyOrders.ts) */
  source?: 'storefront' | 'admin_manual' | 'web' | 'shopify_import';
  createdByAdmin?: {
    id: string;
    email: string;
    name?: string;
  };
  // ── legacy, read-only: from the retired TagadaPay checkout (never written by new orders) ──
  /** Tagada checkout-session id */
  tagadaPaymentId?: string | null;
  /** Tagada Payment object id (pay_...) */
  tagadaProviderPaymentId?: string | null;
  /** Still honoured by the shipping guards so an unpaid legacy card order is never shippable */
  tagadaPaymentStatus?: string;
  tagadaEnv?: 'sandbox' | 'production';
  /** Reserved + confirmed refunds (major units). Guarded so it never exceeds grandTotal. */
  refundedAmount: number;
  /** Portion of refundedAmount still awaiting provider confirmation */
  pendingRefundAmount?: number;
  refundStatus: 'none' | 'initiated' | 'partially_refunded' | 'refunded';

  // ── Public (guest) access & post-payment bookkeeping ────────────────────────
  publicAccessToken?: string;
  paidAt?: Date | null;
  sideEffectsClaimedAt?: Date | null;
  sideEffectsCompletedAt?: Date | null;
  /** Side-effect steps that already succeeded (a queue retry only re-runs the others). */
  sideEffectStepsDone?: string[];
  sideEffectErrors?: ISideEffectError[];
  inventoryDecrementedAt?: Date | null;
  /** Bank transfer / PayID checkout: pay by this date or the order is cancelled (if the job is on). */
  paymentDueAt?: Date | null;
  /** Stock actually reserved at placement (bank transfer checkout), given back on cancellation. */
  stockReservations?: Array<{ product: any; variant?: any | null; quantity: number }>;
  stockReleasedAt?: Date | null;
  /** Browser-generated id of the checkout attempt: a repeated "Complete order" returns the same order. */
  checkoutRequestId?: string;
  /** Set when the (opt-in) abandoned-checkout reminder email was sent for this pending order. */
  abandonedReminderSentAt?: Date | null;
  /** Set when the "order shipped" email was sent (claimed atomically, so it is sent at most once). */
  shipmentEmailSentAt?: Date | null;
  /** Products/variants this order took to/below their low-stock threshold (admin alert email). */
  lowStockAlert?: { items: Array<{ productId: string; variantId?: string | null; productName?: string; variantName?: string; sku?: string; before: number; after: number; threshold: number; soldOut?: boolean }>; at?: Date; sentAt?: Date | null };
  /** Parcel weight sent to Starshipit when the shipment was created (contents + package). */
  shipmentWeight?: { totalGrams: number; itemsGrams: number; packageGrams: number; packageName?: string; packageReason?: string; warnings?: string[]; calculatedAt?: Date };
  oversold?: boolean;
  oversells?: IOversell[];
  discountDescription?: string;
  discountViolation?: { code: string; reason: string; at: Date } | null;
  /** Discount use counted when the order was placed (our checkout) / given back when cancelled */
  discountUsageReservedAt?: Date | null;
  discountUsageReleasedAt?: Date | null;
  suppressConfirmationEmail?: boolean;
  /** Admin unticked "Send order confirmation email" when creating the order: never sent automatically */
  confirmationEmailOptOut?: boolean;
  /** Bank transfer / PayID: the one automatic "final reminder" payment email was sent */
  paymentReminderSentAt?: Date | null;
  /** Last time the customer's order confirmation email was sent (also a timeline entry) */
  confirmationEmailSentAt?: Date | null;

  // ── Shipping Providers ────────────────────────────────────────────────────────
  trackingNumber?: string;
  trackingCarrier?: string;
  labelUrl?: string;
  trackingUrl?: string;
  shipmentStatus?: string;
  shippedAt?: Date;
  /** @deprecated EasyPost is being replaced by Starshipit */
  easyPostShipmentId?: string;
  starshipitOrderId?: string;
  /** Label purchase in progress (admin/orderController createShipment): blocks a second, parallel purchase. */
  shipmentLockUntil?: Date;
  /** Last label purchase got no clear answer from Starshipit (may have been bought): no new purchase for a while. */
  labelUnconfirmedAt?: Date;
  /** Starshipit confirmed a label purchase but no tracking number came back yet: never buy another until it syncs. */
  labelPurchasedAt?: Date;
  /**
   * Possible duplicate shipping label (services/shipping/labelDuplicates.ts): Starshipit reported a
   * second tracking number / a second Starshipit order for this order, or MyPost refused a label
   * because one already existed. Warning only — never changes the order's shipping or tracking.
   */
  labelDuplicate?: {
    detectedAt?: Date;
    lastDetectedAt?: Date;
    reasons?: string[];
    trackingNumbers?: string[];
    starshipitOrderIds?: string[];
    alertedAt?: Date;
    resolvedAt?: Date;
    resolvedBy?: string;
  };
  /** Scheduled tracking refresh: consecutive "order not found in Starshipit" answers (stops at 3). */
  starshipitTrackingMisses?: number;
  /** Scheduled tracking refresh: when this order was last checked (oldest first, so every open order gets its turn). */
  starshipitCheckedAt?: Date;
  /** Where the tracking number came from. "manual" = entered by an admin (label made outside
   *  Starshipit): the Starshipit webhook / refresh then leaves the tracking alone. */
  trackingSource?: 'starshipit' | 'manual';
  /** Delivery progress (services/shipping/deliveryStatus.ts): stage + when each milestone happened. */
  tracking?: {
    stage?: 'label_pending' | 'label_created' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'exception' | 'returned';
    labelCreatedAt?: Date; inTransitAt?: Date; outForDeliveryAt?: Date; deliveredAt?: Date;
    exceptionAt?: Date; returnedAt?: Date; lastUpdateAt?: Date;
  };

  // ── Metadata ─────────────────────────────────────────────────────────────────
  tags?: string[];
  adminNotes?: string;
  comments?: { text: string; createdAt: Date }[];
  isDeleted?: boolean;

  // ── Validation ───────────────────────────────────────────────────────────────
  addressValidation?: {
    isValid: boolean;
    needsReview: boolean;
    validationMessage?: string;
    suggestedAddress?: any;
    /** Soft hint: Google placed the address on one unit of a multi-unit building but no unit was entered. Never blocks a label. */
    possibleMissingUnit?: boolean;
    googleResponse?: any;
    checkedAt?: Date;
  };

  /** The storefront visitor who checked out: analytics IDs + approximate location (server IP lookup, IP not stored; not the address). */
  visitor?: { sessionId?: string; visitorId?: string; checkoutId?: string; country?: string; region?: string; city?: string };

  // ── Attribution ──────────────────────────────────────────────────────────────
  attribution?: {
    firstTouch?: IAttributionTouch;
    lastTouch?: IAttributionTouch;
  };

  createdAt: Date;
  updatedAt: Date;
}

// ─── Address sub-schema ────────────────────────────────────────────────────────

const addressSchema = new mongoose.Schema<IAddressObj>(
  {
    name: { type: String, trim: true },
    company: { type: String, trim: true },
    street1: { type: String, trim: true },
    street2: { type: String, trim: true },
    city: { type: String, trim: true },
    state: { type: String, trim: true },
    zip: { type: String, trim: true },
    country: { type: String, trim: true },
    phone: { type: String, trim: true },
  },
  { _id: false }
);

// ─── Line Item sub-schema ──────────────────────────────────────────────────────

const lineItemSchema = new mongoose.Schema<ILineItem>(
  {
    title: { type: String, required: true },
    variantTitle: { type: String },
    sku: { type: String },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true },
    subtotal: { type: Number, required: true },
    productImageUrl: { type: String },
  },
  { _id: false }
);

// ─── Main schema ───────────────────────────────────────────────────────────────

const orderSchema = new mongoose.Schema<IOrder>(
  {
    // ── Identifiers ─────────────────────────────────────────────────────────────
    orderNumber: { type: String, unique: true, sparse: true },
    // legacy, read-only: from the retired TagadaPay checkout
    tagadaOrderId: { type: String },
    tagadaSessionId: { type: String },

    // ── Customer ─────────────────────────────────────────────────────────────────
    customer: {
      firstName: { type: String, trim: true },
      lastName: { type: String, trim: true },
      email: { type: String, trim: true },
      phone: { type: String, trim: true },
    },
    customerEmail: { type: String, trim: true },
    customerName: { type: String, trim: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false },

    // ── Addresses ─────────────────────────────────────────────────────────────────
    shippingAddressObj: { type: addressSchema },
    billingAddressObj: { type: addressSchema },
    shippingAddress: { type: String, trim: true },

    // ── Line Items ───────────────────────────────────────────────────────────────
    lineItems: { type: [lineItemSchema], default: undefined },
    products: [
      {
        product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
        quantity: { type: Number, min: 1 },
        price: { type: Number },
        variant: { type: mongoose.Schema.Types.ObjectId, default: null },
        tagadaVariantId: { type: String }, // legacy, read-only: from the retired TagadaPay checkout
        sku: { type: String },
        title: { type: String },
        variantTitle: { type: String },
      },
    ],

    // ── Totals ───────────────────────────────────────────────────────────────────
    subtotal: { type: Number },
    shippingAmount: { type: Number },
    taxAmount: { type: Number },
    discountAmount: { type: Number },
    couponCode: { type: String, trim: true },
    grandTotal: { type: Number },
    totalAmount: { type: Number, min: 0 },
    currency: { type: String, default: 'AUD' },

    // ── Shipping ─────────────────────────────────────────────────────────────────
    shippingMethodName: { type: String },
    shippingMethodCode: { type: String },
    deliveryStatus: {
      type: String,
      enum: ['pending', 'tracking_added', 'in_transit', 'delivered'],
    },

    // ── Status ───────────────────────────────────────────────────────────────────
    status: {
      type: String,
      enum: ['pending', 'processing', 'shipped', 'delivered', 'cancelled'],
      default: 'pending',
    },
    fulfilmentStatus: {
      type: String,
      enum: ['unfulfilled', 'fulfilled', 'partial'],
      default: 'unfulfilled',
    },
    paymentMethod: {
      type: String,
      // 'tagada': legacy card orders (retired TagadaPay checkout) — must stay so old orders validate on save
      enum: ['tagada', 'payid', 'bank_transfer', 'international_bank_transfer', 'manual_offline'],
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'cancelled', 'partially_refunded', 'refunded'],
      default: 'pending',
    },
    source: {
      type: String,
      enum: ['storefront', 'admin_manual', 'web', 'shopify_import'],
      default: 'storefront',
    },
    createdByAdmin: {
      id: { type: String },
      email: { type: String },
      name: { type: String }
    },

    // ── TagadaPay — legacy, read-only: from the retired TagadaPay checkout ──────────
    // No defaults: new orders no longer get these fields at all.
    tagadaPaymentId: { type: String },
    tagadaProviderPaymentId: { type: String },
    tagadaPaymentStatus: {
      type: String,
      enum: ['initiated', 'authorized', 'captured', 'failed', 'refunded', 'partially_refunded', 'succeeded', 'pending', 'cancelled', 'unknown'],
    },
    tagadaEnv: {
      type: String,
      enum: ['sandbox', 'production'],
    },
    refundedAmount: {
      type: Number,
      default: 0
    },
    pendingRefundAmount: { type: Number, default: 0, min: 0 },
    refundStatus: {
      type: String,
      enum: ['none', 'initiated', 'partially_refunded', 'refunded'],
      default: 'none'
    },

    // ── Public access & post-payment bookkeeping (H-4 / M-13) ─────────────────
    publicAccessToken: { type: String, select: false, index: true },
    paidAt: { type: Date, default: null },
    sideEffectsClaimedAt: { type: Date, default: null },
    sideEffectsCompletedAt: { type: Date, default: null },
    sideEffectStepsDone: { type: [String], default: undefined },
    abandonedReminderSentAt: { type: Date, default: null },
    shipmentEmailSentAt: { type: Date, default: null },
    lowStockAlert: {
      items: [{
        _id: false,
        productId: String, variantId: String, productName: String, variantName: String, sku: String,
        before: Number, after: Number, threshold: Number, soldOut: Boolean,
      }],
      at: Date,
      sentAt: { type: Date, default: null },
    },
    shipmentWeight: {
      totalGrams: { type: Number },
      itemsGrams: { type: Number },
      packageGrams: { type: Number },
      packageName: { type: String },
      packageReason: { type: String },
      warnings: { type: [String], default: undefined },
      calculatedAt: { type: Date },
    },
    sideEffectErrors: {
      type: [{
        step: { type: String },
        message: { type: String },
        at: { type: Date },
      }],
      default: undefined,
    },
    inventoryDecrementedAt: { type: Date, default: null },
    paymentDueAt: { type: Date, default: null },
    stockReservations: {
      type: [{ _id: false, product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' }, variant: { type: mongoose.Schema.Types.ObjectId, default: null }, quantity: Number }],
      default: undefined,
    },
    stockReleasedAt: { type: Date, default: null },
    checkoutRequestId: { type: String, trim: true, maxlength: 100 },
    oversold: { type: Boolean, default: false },
    oversells: {
      type: [{
        product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
        variant: { type: mongoose.Schema.Types.ObjectId, default: null },
        sku: { type: String },
        quantity: { type: Number },
        at: { type: Date },
      }],
      default: undefined,
    },
    discountDescription: { type: String, trim: true },
    discountViolation: {
      code: { type: String },
      reason: { type: String },
      at: { type: Date },
    },
    discountUsageReservedAt: { type: Date, default: null },
    discountUsageReleasedAt: { type: Date, default: null },
    suppressConfirmationEmail: { type: Boolean, default: false },
    confirmationEmailOptOut: { type: Boolean, default: false },
    paymentReminderSentAt: { type: Date, default: null },
    confirmationEmailSentAt: { type: Date, default: null },

    // ── Shipping Providers ────────────────────────────────────────────────────────
    trackingNumber: { type: String },
    trackingCarrier: { type: String },
    labelUrl: { type: String },
    trackingUrl: { type: String },
    shipmentStatus: { type: String },
    shippedAt: { type: Date },
    easyPostShipmentId: { type: String },
    starshipitOrderId: { type: String },
    shipmentLockUntil: { type: Date },
    labelUnconfirmedAt: { type: Date },
    labelPurchasedAt: { type: Date },
    labelDuplicate: {
      type: new mongoose.Schema({
        detectedAt: Date,
        lastDetectedAt: Date,
        reasons: [String],
        trackingNumbers: [String],
        starshipitOrderIds: [String],
        alertedAt: Date,
        resolvedAt: Date,
        resolvedBy: String,
      }, { _id: false }),
      default: undefined,
    },
    starshipitTrackingMisses: { type: Number },
    starshipitCheckedAt: { type: Date },
    trackingSource: { type: String, enum: ['starshipit', 'manual'] },
    tracking: {
      stage: { type: String, enum: ['label_pending', 'label_created', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'returned'] },
      labelCreatedAt: { type: Date }, inTransitAt: { type: Date }, outForDeliveryAt: { type: Date }, deliveredAt: { type: Date },
      exceptionAt: { type: Date }, returnedAt: { type: Date }, lastUpdateAt: { type: Date },
    },

    // ── Metadata ─────────────────────────────────────────────────────────────────
    tags: [{ type: String }],
    adminNotes: { type: String },
    comments: [{
      text: { type: String, required: true },
      createdAt: { type: Date, default: Date.now }
    }],
    isDeleted: { type: Boolean, default: false },

    // ── Validation ───────────────────────────────────────────────────────────────
    addressValidation: {
      isValid: { type: Boolean },
      needsReview: { type: Boolean },
      validationMessage: { type: String },
      suggestedAddress: { type: mongoose.Schema.Types.Mixed },
      possibleMissingUnit: { type: Boolean },
      googleResponse: { type: mongoose.Schema.Types.Mixed },
      checkedAt: { type: Date }
    },

    // Analytics session + location of the visitor at checkout, so the server-side purchase event
    // joins the visitor's session in Live View / funnels (the shipping address is not the visitor)
    visitor: {
      sessionId: { type: String, trim: true, maxlength: 128 },
      visitorId: { type: String, trim: true, maxlength: 64 },
      checkoutId: { type: String, trim: true, maxlength: 64 },
      country: { type: String, trim: true, maxlength: 100 },
      region: { type: String, trim: true, maxlength: 100 },
      city: { type: String, trim: true, maxlength: 100 },
    },

    // ── Attribution ──────────────────────────────────────────────────────────────
    attribution: {
      firstTouch: {
        source: { type: String, trim: true },
        channel: { type: String, trim: true },
        sourceDomain: { type: String, trim: true },
        referrerUrl: { type: String, trim: true },
        landingPage: { type: String, trim: true },
        utmSource: { type: String, trim: true },
        utmMedium: { type: String, trim: true },
        utmCampaign: { type: String, trim: true },
        utmContent: { type: String, trim: true },
        utmTerm: { type: String, trim: true },
        utmId: { type: String, trim: true },
        gclid: { type: String, trim: true },
        fbclid: { type: String, trim: true },
        ttclid: { type: String, trim: true },
        msclkid: { type: String, trim: true },
        sessionId: { type: String, trim: true },
        capturedAt: { type: Date }
      },
      lastTouch: {
        source: { type: String, trim: true },
        channel: { type: String, trim: true },
        sourceDomain: { type: String, trim: true },
        referrerUrl: { type: String, trim: true },
        landingPage: { type: String, trim: true },
        utmSource: { type: String, trim: true },
        utmMedium: { type: String, trim: true },
        utmCampaign: { type: String, trim: true },
        utmContent: { type: String, trim: true },
        utmTerm: { type: String, trim: true },
        utmId: { type: String, trim: true },
        gclid: { type: String, trim: true },
        fbclid: { type: String, trim: true },
        ttclid: { type: String, trim: true },
        msclkid: { type: String, trim: true },
        sessionId: { type: String, trim: true },
        capturedAt: { type: Date }
      }
    }
  },
  { timestamps: true }
);

// Indexes for fast admin queries
orderSchema.index({ paymentStatus: 1 });
orderSchema.index({ fulfilmentStatus: 1 });
orderSchema.index({ status: 1 });
// Legacy TagadaPay indexes (kept; the fields are read-only history from the retired checkout).
// tagadaPaymentId is unique only among real string values (null / missing allowed many times).
// Coexists with the old non-unique `tagadaPaymentId_1` index (nothing is dropped). Placeholder
// 'unknown' values must be set to null first — see src/scripts/migrations/2026-10-payment-indexes.ts.
orderSchema.index(
  { tagadaPaymentId: 1 },
  { name: 'tagadaPaymentId_unique_str', unique: true, partialFilterExpression: { tagadaPaymentId: { $type: 'string' } } }
);
orderSchema.index({ tagadaProviderPaymentId: 1 }, { sparse: true });
orderSchema.index({ tagadaOrderId: 1 }, { sparse: true });
// One order per checkout attempt (double-clicked "Complete order" / retried request)
orderSchema.index({ checkoutRequestId: 1 }, { unique: true, partialFilterExpression: { checkoutRequestId: { $type: 'string' } } });
// Unpaid bank transfer orders past their due date (cancellation job)
orderSchema.index({ paymentStatus: 1, paymentMethod: 1, paymentDueAt: 1 });
orderSchema.index({ tagadaSessionId: 1 }, { sparse: true });
orderSchema.index({ customerEmail: 1 });
orderSchema.index({ user: 1 });
orderSchema.index({ couponCode: 1, customerEmail: 1 }, { sparse: true });
orderSchema.index({ 'customer.email': 1 });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ 'attribution.firstTouch.source': 1 });
orderSchema.index({ 'attribution.firstTouch.channel': 1 });
orderSchema.index({ 'attribution.firstTouch.utmCampaign': 1 });
// Compound indexes for common admin filter + sort combinations
orderSchema.index({ paymentStatus: 1, createdAt: -1 });
orderSchema.index({ fulfilmentStatus: 1, createdAt: -1 });
orderSchema.index({ 'customer.email': 1, createdAt: -1 });
orderSchema.index({ source: 1, createdAt: -1 });
export const Order = mongoose.model<IOrder>('Order', orderSchema);
export default Order;
