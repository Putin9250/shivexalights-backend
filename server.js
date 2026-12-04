import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import dotenv from "dotenv";
import NodeCache from "node-cache";
import Product from "./models/Product.js";
import Order from "./models/Order.js";
import Razorpay from "razorpay";
import Subscriber from "./models/Subscriber.js";
import Blog from "./models/Blog.js";
import Testimonial from "./models/Testimonial.js";
import { registerStorefrontSettings } from "./storefrontSettings.js";
import { makeCustomerAuth, registerAdminAuth, requestLimit, requireAdmin } from "./security.js";
import { registerOrders } from "./orders.js";

dotenv.config();

const cache = new NodeCache({ stdTTL: 300, checkperiod: 60 });

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

const app = express();

app.set("trust proxy", process.env.RENDER === "true" ? 1 : false);
app.disable("x-powered-by");
const isProduction = process.env.NODE_ENV === "production" || process.env.RENDER === "true";
const allowedOrigins = new Set([
  ...(!isProduction ? ["http://localhost:5173", "http://127.0.0.1:5173"] : []),
  "https://shivexalights.in",
  "https://www.shivexalights.in",
  process.env.CLIENT_ORIGIN,
].filter(Boolean));
const previewOrigin = "https://putin9250.github.io";
const publicPreviewPaths = /^\/api\/(?:health|products(?:\/[^/]+)?|blogs(?:\/[^/]+)?|testimonials|storefront-settings)\/?$/;
app.use(cors((req, callback) => {
  const origin = req.get("Origin");
  const method = req.method === "OPTIONS" ? req.get("Access-Control-Request-Method") : req.method;
  const previewRead = origin === previewOrigin &&
    (method === "GET" || method === "HEAD") && publicPreviewPaths.test(req.path);

  if (origin && !allowedOrigins.has(origin) && !previewRead) {
    return callback(new Error("Origin is not allowed by CORS"));
  }
  return callback(null, {
    origin: true,
    methods: previewRead ? ["GET", "HEAD", "OPTIONS"] : ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    exposedHeaders: ["Retry-After"],
  });
}));
app.use((req, res, next) => {
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});
app.use(express.json({ limit: "100kb", inflate: false }));
registerAdminAuth(app);
registerStorefrontSettings(app);
registerOrders(app, makeCustomerAuth(allowedOrigins), razorpay, () => cache.flushAll());

const productFields = ["title", "description", "seoTitle", "seoDescription", "seoKeywords", "price", "oldPrice", "stock",
  "categories", "subCategories", "sizes", "img", "img2", "img3", "img4", "isNew", "isFeatured", "isTrending", "recommendedProducts"];
const blogFields = ["title", "slug", "excerpt", "content", "coverImg", "author", "tags", "relatedProducts", "isPublished", "seoTitle", "seoDescription"];
const testimonialFields = ["name", "role", "comment", "rating", "avatar", "isFeatured"];
const pickFields = (input, fields) => Object.fromEntries(fields.filter((field) => Object.hasOwn(input || {}, field))
  .map((field) => [field, input[field]]));

const xmlEscape = (value) => String(value || "").replace(/[<>&'\"]/g, (character) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[character]));
const publicSiteUrl = (req) => (process.env.PUBLIC_SITE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");

app.get("/robots.txt", (req, res) => {
  const siteUrl = publicSiteUrl(req);
  res.type("text/plain").send(`User-agent: *\nAllow: /\nDisallow: /admin\nSitemap: ${siteUrl}/sitemap.xml\n`);
});

app.get("/sitemap.xml", async (req, res) => {
  try {
    const siteUrl = publicSiteUrl(req);
    const [products, blogs] = await Promise.all([
      Product.find({}, "_id updatedAt").lean(),
      Blog.find({ isPublished: true }, "_id updatedAt").lean(),
    ]);
    const staticRoutes = ["/", "/products", "/about", "/contact", "/blogs"];
    const urls = [
      ...staticRoutes.map((path) => ({ loc: `${siteUrl}/#${path}` })),
      ...products.map((product) => ({ loc: `${siteUrl}/#/product/${product._id}`, lastmod: product.updatedAt })),
      ...blogs.map((blog) => ({
  loc: `${siteUrl}/#/blog/${blog.slug || blog._id}`,
  lastmod: blog.updatedAt,
})),
    ];
    const body = urls.map(({ loc, lastmod }) => `<url><loc>${xmlEscape(loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString().slice(0, 10)}</lastmod>` : ""}</url>`).join("");
    res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}</urlset>`);
  } catch (error) {
    res.status(500).type("application/xml").send("<?xml version=\"1.0\" encoding=\"UTF-8\"?><error>Unable to build sitemap</error>");
  }
});

// ─── DB ───────────────────────────────────────────────────────────────────────
mongoose
  .connect(process.env.MONGO_URL)
  .then(() => console.log("DB connected"))
  .catch((err) => console.log(err));

// ─── Health check ─────────────────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.send("API is running...");
});

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", uptime: process.uptime(), time: new Date() });
});

// ─── Newsletter subscription ──────────────────────────────────────────────────
app.post("/api/subscribe", requestLimit(10, 15 * 60_000), async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";

  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Valid email required" });
  }

  try {
    await Subscriber.updateOne({ email }, { $setOnInsert: { email } }, { upsert: true });
    res.json({ message: "Subscribed successfully" });
  } catch (err) {
    if (err?.code === 11000) return res.json({ message: "Subscribed successfully" });
    res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/subscribers", requireAdmin, async (req, res) => {
  try {
    const subscribers = await Subscriber.find().sort({ subscribedAt: -1 });
    res.json(subscribers);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch subscribers" });
  }
});

app.delete("/api/subscribers/:id", requireAdmin, async (req, res) => {
  try {
    await Subscriber.findByIdAndDelete(req.params.id);
    res.json({ message: "Subscriber removed" });
  } catch (err) {
    res.status(500).json({ error: "Failed to remove subscriber" });
  }
});

// ─── GET all products — paginated, cached, filtered ──────────────────────────
//
//  Query params:
//    featured  = "true"          → filter isFeatured
//    trending  = "true"          → filter isTrending
//    category  = "chandelier"    → filter by category string
//    limit     = 12              → results per page  (max 100)
//    page      = 1               → page number (1-based)
//
//  Response shape:
//    { products: [...], total, page, limit, totalPages, hasMore }
//
app.get("/api/products", async (req, res) => {
  try {
    const {
      featured,
      trending,
      category,
      limit  = 12,
      page   = 1,
    } = req.query;

    // Build filter
    const filter = {};
    if (featured === "true") filter.isFeatured = true;
    if (trending === "true") filter.isTrending = true;
    if (category !== undefined && (typeof category !== "string" || category.length > 150)) {
      return res.status(400).json({ error: "Invalid product category." });
    }
    if (category) filter.categories = category;

    const parsedLimit = Math.min(Math.max(parseInt(limit) || 12, 1), 100);
    const parsedPage  = Math.max(parseInt(page)  || 1,  1);
    const skip        = (parsedPage - 1) * parsedLimit;

    // Cache key includes all query params
    const cacheKey = JSON.stringify(req.query);
    const cached   = cache.get(cacheKey);
    res.set("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    if (cached) return res.json(cached);

    // Parallel fetch: page of products + total count
    const [products, total] = await Promise.all([
      Product.find(filter).sort({ _id: 1 }).skip(skip).limit(parsedLimit).lean(),
      Product.countDocuments(filter),
    ]);

    const result = {
      products,
      total,
      page:       parsedPage,
      limit:      parsedLimit,
      totalPages: Math.ceil(total / parsedLimit),
      hasMore:    parsedPage * parsedLimit < total,
    };

    cache.set(cacheKey, result);
    res.json(result);
  } catch (err) {
    console.error("GET /api/products error:", err);
    res.status(500).json({ error: "Failed to fetch products" });
  }
});

// ─── GET single product by ID ─────────────────────────────────────────────────
app.get("/api/products/:id", async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).populate("recommendedProducts");
    if (!product) return res.status(404).json({ message: "Product not found" });
    res.json(product);
  } catch (err) {
    res.status(500).json({ error: "The request could not be completed." });
  }
});

// ─── POST create product ──────────────────────────────────────────────────────
app.post("/api/products", requireAdmin, async (req, res) => {
  try {
    const newProduct = new Product(pickFields(req.body, productFields));
    const savedProduct = await newProduct.save();
    cache.flushAll();
    res.json(savedProduct);
  } catch (err) {
    res.status(500).json({ error: "The request could not be completed." });
  }
});

app.put("/api/products/:id", requireAdmin, async (req, res) => {
  try {
    const updatedProduct = await Product.findByIdAndUpdate(req.params.id, { $set: pickFields(req.body, productFields) }, {
      new: true,
      runValidators: true,
    });
    if (!updatedProduct) return res.status(404).json({ message: "Product not found" });
    cache.flushAll();
    res.json(updatedProduct);
  } catch (err) {
    res.status(500).json({ error: "Failed to update product" });
  }
});

app.patch("/api/orders/:id", requireAdmin, async (req, res) => {
  try {
    const status = req.body?.status;
    if (!["Pending", "COD", "Paid", "Processing", "Shipped", "Delivered", "Cancelled"].includes(status)) {
      return res.status(400).json({ error: "Invalid order status." });
    }
    const updated = await Order.findOneAndUpdate({ _id: req.params.id, archived: { $ne: true } }, { orderStatus: status }, { new: true });
    if (!updated) return res.status(404).json({ error: "Order not found." });
    res.json(updated);
  } catch (err) { res.status(500).json({ error: "The request could not be completed." }); }
});

app.delete("/api/orders/:id", requireAdmin, async (req, res) => {
  try {
    await Order.findByIdAndUpdate(req.params.id, { archived: true });
    res.json({ message: "Order deleted" });
  } catch (err) { res.status(500).json({ error: "The request could not be completed." }); }
});

app.delete("/api/products/:id", requireAdmin, async (req, res) => {
  try {
    await Product.findByIdAndDelete(req.params.id);
    cache.flushAll();
    res.json({ message: "Product deleted" });
  } catch (err) { res.status(500).json({ error: "The request could not be completed." }); }
});
// GET all orders (admin only)
app.get("/api/orders", requireAdmin, async (req, res) => {
  try {
    const orders = await Order.find({ archived: { $ne: true } }).sort({ createdAt: -1 });
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch orders" });
  }
});

// ─── BLOGS API ─────────────────────────────────────────────────────────────────
app.get("/api/blogs", async (req, res) => {
  try {
    const blogs = await Blog.find({ isPublished: true }, "title slug excerpt coverImg author tags relatedProducts createdAt").sort({ createdAt: -1 }).lean();
    res.json(blogs);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch blogs" });
  }
});

app.get("/api/admin/blogs", requireAdmin, async (req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    return res.json(await Blog.find().sort({ createdAt: -1 }).lean());
  } catch {
    return res.status(500).json({ error: "Failed to fetch admin blog posts." });
  }
});

app.get("/api/blogs/:slugOrId", async (req, res) => {
  try {
    const { slugOrId } = req.params;

    let blog = await Blog.findOne({ slug: slugOrId });

    // Backward compatibility for old blog URLs
    if (!blog && mongoose.Types.ObjectId.isValid(slugOrId)) {
      blog = await Blog.findOne({ _id: slugOrId, isPublished: true });
    }

    if (!blog?.isPublished) {
      return res.status(404).json({ message: "Blog not found" });
    }

    const [article, latestBlogs] = await Promise.all([
      blog.populate("relatedProducts", "title img price sizes.name sizes.price"),
      Blog.find({ isPublished: true, _id: { $ne: blog._id } }, "title slug coverImg createdAt")
        .sort({ createdAt: -1 }).limit(4).lean(),
    ]);
    res.json({ ...article.toObject(), latestBlogs });
  } catch (err) {
    console.error("Get blog error:", err);
    res.status(500).json({ error: "Failed to fetch blog" });
  }
});

app.post("/api/blogs", requireAdmin, async (req, res) => {
  try {
    const newBlog = new Blog(pickFields(req.body, blogFields));
    const savedBlog = await newBlog.save();
    res.json(savedBlog);
  } catch (err) {
    res.status(500).json({ error: "The request could not be completed." });
  }
});

app.put("/api/blogs/:id", requireAdmin, async (req, res) => {
  try {
    const updatedBlog = await Blog.findByIdAndUpdate(req.params.id, { $set: pickFields(req.body, blogFields) }, { new: true, runValidators: true });
    res.json(updatedBlog);
  } catch (err) {
    res.status(500).json({ error: "The request could not be completed." });
  }
});

app.delete("/api/blogs/:id", requireAdmin, async (req, res) => {
  try {
    await Blog.findByIdAndDelete(req.params.id);
    res.json({ message: "Blog deleted" });
  } catch (err) {
    res.status(500).json({ error: "The request could not be completed." });
  }
});

// ─── TESTIMONIALS API ──────────────────────────────────────────────────────────
app.get("/api/testimonials", async (req, res) => {
  try {
    const testimonials = await Testimonial.find().sort({ createdAt: -1 });
    res.json(testimonials);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch testimonials" });
  }
});

app.post("/api/testimonials", requireAdmin, async (req, res) => {
  try {
    const newTestimonial = new Testimonial(pickFields(req.body, testimonialFields));
    const savedTestimonial = await newTestimonial.save();
    res.json(savedTestimonial);
  } catch (err) {
    res.status(500).json({ error: "The request could not be completed." });
  }
});

app.delete("/api/testimonials/:id", requireAdmin, async (req, res) => {
  try {
    await Testimonial.findByIdAndDelete(req.params.id);
    res.json({ message: "Testimonial deleted" });
  } catch (err) {
    res.status(500).json({ error: "The request could not be completed." });
  }
});

app.use((error, _req, res, _next) => {
  const status = [400, 413, 415].includes(error.status) ? error.status : 500;
  res.status(status).json({ error: status === 500 ? "The request could not be completed." : "Invalid request body." });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
