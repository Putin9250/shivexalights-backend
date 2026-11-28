import mongoose from "mongoose";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import Product from "./models/Product.js";
import Order from "./models/Order.js";
import { requestLimit } from "./security.js";

class CheckoutError extends Error {}
const orderError = (res, error) => res.status(error instanceof CheckoutError ? 400 : 503).json({
  error: error instanceof CheckoutError ? error.message : "Checkout is temporarily unavailable.",
});

function addressFields(input) {
  const out = {};
  for (const [field, length] of Object.entries({ name: 120, email: 254, phoneNumber: 10, address: 600, pin: 6 })) {
    const value = typeof input?.[field] === "string" ? input[field].trim() : "";
    if (!value || value.length > length) throw new CheckoutError("Review your delivery details.");
    out[field] = value;
  }
  if (!/^[0-9]{10}$/.test(out.phoneNumber) || !/^[0-9]{6}$/.test(out.pin) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new CheckoutError("Review your phone number, PIN code and email.");
  return out;
}

async function cartDetails(items, session = null, consume = false) {
  if (!Array.isArray(items) || !items.length || items.length > 50) throw new CheckoutError("Review the items in your cart.");
  const ids = new Set();
  const seen = new Set();
  for (const item of items) {
    const id = item?.documentId || item?.id;
    const size = item?.size;
    if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id) ||
        !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000 ||
        (size != null && (typeof size !== "string" || size.length > 120))) throw new CheckoutError("Review the items in your cart.");
    const key = JSON.stringify([id.toLowerCase(), size || null]);
    if (seen.has(key)) throw new CheckoutError("Review duplicate items in your cart.");
    seen.add(key);
    ids.add(id.toLowerCase());
  }
  const docs = await Product.find({ _id: { $in: [...ids] } }).session(session);
  const lookup = new Map(docs.map((doc) => [String(doc._id), doc]));
  const stocks = new Map();
  let amount = 0;
  const products = items.map((item) => {
    const documentId = (item.documentId || item.id).toLowerCase();
    const product = lookup.get(documentId);
    if (!product) throw new CheckoutError("An item in your cart is no longer available.");
    const sizes = product.sizes || [];
    const size = item.size ? sizes.find((entry) => entry.name === item.size) : null;
    if ((item.size && !size) || (!size && sizes.length)) throw new CheckoutError("Choose an available size for " + product.title + ".");
    const stock = Number.isFinite(size?.stock) ? size : product;
    const available = stocks.get(stock) ?? Number(stock.stock || 0);
    if (!Number.isFinite(available) || available < item.quantity) throw new CheckoutError("Insufficient stock for " + product.title + ".");
    stocks.set(stock, available - item.quantity);
    const paise = Math.round(Number(size?.price ?? product.price) * 100);
    if (!Number.isSafeInteger(paise) || paise <= 0) throw new CheckoutError("An item has an invalid price.");
    amount += paise * item.quantity;
    return { documentId, title: product.title, quantity: item.quantity, price: paise / 100, img: product.img, size: size?.name || null };
  });
  if (!Number.isSafeInteger(amount)) throw new CheckoutError("Order total is invalid.");
  if (consume) {
    for (const [stock, remaining] of stocks) stock.stock = remaining;
    for (const doc of docs) await doc.save({ session });
  }
  const hash = createHash("sha256").update(JSON.stringify(products
    .map(({ documentId, size, quantity, price }) => JSON.stringify([documentId, size, quantity, price])).sort())).digest("hex");
  return { products, amount, hash };
}

async function verifyPayment(gateway, input, customer) {
  const paymentId = input?.paymentId;
  const orderId = input?.paymentOrderId;
  const signature = input?.paymentSignature;
  if (typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
      typeof orderId !== "string" || !/^order_[A-Za-z0-9]+$/.test(orderId) ||
      typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) throw new CheckoutError("A verified payment is required.");
  const order = await gateway.orders.fetch(orderId);
  if (order.id !== orderId || order.notes?.customer !== customer || order.currency !== "INR") throw new CheckoutError("A verified payment is required.");
  const expected = createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(order.id + "|" + paymentId).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw new CheckoutError("A verified payment is required.");
  const payment = await gateway.payments.fetch(paymentId);
  if (payment.order_id !== order.id || payment.status !== "captured" || payment.currency !== "INR" ||
      payment.amount !== order.amount || Number(payment.amount_refunded || 0) > 0) throw new CheckoutError("A captured payment is required.");
  return order;
}

export function registerOrders(app, requireCustomer, gateway, invalidateCache) {
  const limit = requestLimit(30, 10 * 60_000, (req) => req.customerId);
  app.post("/api/orders/validate", requireCustomer, limit, async (req, res) => {
    try {
      const cart = await cartDetails(req.body?.products);
      res.json({ valid: true, amount: cart.amount });
    } catch (error) { orderError(res, error); }
  });

  app.post("/api/orders/create-razorpay-order", requireCustomer, limit, async (req, res) => {
    try {
      await Order.init();
      const cart = await cartDetails(req.body?.products);
      if (cart.amount !== req.body.amount) throw new CheckoutError("Prices changed. Review your cart before paying.");
      const order = await gateway.orders.create({
        amount: cart.amount, currency: "INR", receipt: randomUUID(),
        notes: { customer: req.customerId, cart: cart.hash },
      });
      res.json({ id: order.id, currency: order.currency, amount: order.amount, key: process.env.RAZORPAY_KEY_ID });
    } catch (error) { orderError(res, error); }
  });

  app.get("/api/orders/user/:userId", requireCustomer, async (req, res) => {
    if (req.params.userId !== req.customerId) return res.status(403).json({ error: "Order access denied." });
    try {
      res.json(await Order.find({ userId: req.customerId, archived: { $ne: true } }).sort({ createdAt: -1 }));
    } catch (error) { orderError(res, error); }
  });

  app.post("/api/orders", requireCustomer, limit, async (req, res) => {
    const input = req.body?.data;
    const cod = input?.orderStatus === "COD";
    let checkoutKey;
    try {
      const address = addressFields(input);
      if (cod && (typeof input.paymentId !== "string" || !/^COD_[a-f0-9-]{8,40}$/i.test(input.paymentId))) {
        throw new CheckoutError("Order reference is invalid.");
      }
      const payment = cod ? null : await verifyPayment(gateway, input, req.customerId);
      checkoutKey = cod ? "cod:" + req.customerId + ":" + input.paymentId : "online:" + payment.id;
      await Order.init();
      const order = await mongoose.connection.transaction(async (session) => {
        const previous = await Order.findOne({ checkoutKey, userId: req.customerId }).session(session);
        if (previous) return previous;
        const cart = await cartDetails(input.products, session, true);
        if (Math.round(Number(input.totalAmount) * 100) !== cart.amount ||
            (payment && (payment.amount !== cart.amount || payment.notes?.cart !== cart.hash))) {
          throw new CheckoutError("The order total no longer matches this cart.");
        }
        const [saved] = await Order.create([{
          ...address, products: cart.products, totalAmount: cart.amount / 100, checkoutKey,
          paymentId: input.paymentId, orderStatus: cod ? "COD" : "PAID", userId: req.customerId,
        }], { session });
        return saved;
      });
      invalidateCache();
      res.json({ _id: order._id });
    } catch (error) {
      if (error?.code === 11000 && checkoutKey) {
        const existing = await Order.findOne({ checkoutKey, userId: req.customerId }).select("_id").lean();
        if (existing) return res.json(existing);
      }
      orderError(res, error);
    }
  });
}
