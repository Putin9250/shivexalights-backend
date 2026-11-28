import { timingSafeEqual } from "node:crypto";
import mongoose from "mongoose";

const textLimits = {
  announcement: 180, heroTitle: 100, heroSubtitle: 280, heroImage: 2048,
  heroMobileImage: 2048, heroMobileImage2: 2048, heroMobileImage3: 2048,
  contactPhone: 24, contactWhatsApp: 24, contactEmail: 254, contactAddress: 300,
  contactMapUrl: 2048, contactMapEmbed: 2048,
  seoTitle: 120, seoDescription: 320, seoKeywords: 500,
};
const toggles = ["showAnnouncement", "showFeatured", "showTrending", "showTestimonials", "showNewsletter"];
const guideSlugs = ["delivery", "returns", "lighting-size-guide"];
const guideLinkPaths = new Set([...guideSlugs.map((slug) => "/" + slug), "/contact", "/order", "/collection"]);

const guideSectionSchema = new mongoose.Schema({
  title: String,
  body: String,
  items: { type: [String], default: undefined },
  link: { to: String, label: String },
}, { _id: false });
const guideSchema = new mongoose.Schema({
  title: String,
  description: String,
  sections: { type: [guideSectionSchema], default: undefined },
}, { _id: false });

const schema = new mongoose.Schema({
  _id: String,
  shoppingGuides: Object.fromEntries(guideSlugs.map((slug) => [slug, { type: guideSchema }])),
  filterCategories: { type: [String], default: undefined },
  ...Object.fromEntries(Object.keys(textLimits).map((key) => [key, String])),
  ...Object.fromEntries(toggles.map((key) => [key, Boolean])),
});
const Settings = mongoose.model("StorefrontSettings", schema);
const filter = { _id: "storefront" };
const fields = [...Object.keys(textLimits), ...toggles, "filterCategories", "shoppingGuides"];

function publicSettings(document) {
  return Object.fromEntries(fields.filter((key) => document?.[key] !== undefined)
    .map((key) => [key, document[key]]));
}

function readText(value, limit, required = true) {
  const text = typeof value === "string" ? value.trim() : undefined;
  if (text === undefined || text.length > limit || (required && !text)) return null;
  return text;
}

function normalizeShoppingGuide(guide) {
  const title = readText(guide?.title, 120);
  const description = readText(guide?.description, 320);
  if (!title || !description || !Array.isArray(guide?.sections) ||
      guide.sections.length < 1 || guide.sections.length > 8) return null;

  const sections = [];
  for (const section of guide.sections) {
    const sectionTitle = readText(section?.title, 120);
    const body = readText(section?.body ?? "", 1800, false);
    const rawItems = section?.items ?? [];
    if (!sectionTitle || body === null || !Array.isArray(rawItems) || rawItems.length > 10) return null;
    const items = rawItems.map((item) => readText(item, 240));
    if (items.some((item) => !item) || (!body && !items.length)) return null;

    const normalized = { title: sectionTitle };
    if (body) normalized.body = body;
    if (items.length) normalized.items = items;
    if (section.link != null) {
      const label = readText(section.link.label, 70);
      if (!label || !guideLinkPaths.has(section.link.to)) return null;
      normalized.link = { to: section.link.to, label };
    }
    sections.push(normalized);
  }
  return { title, description, sections };
}

export function hasStorefrontAdminKey(req) {
  const key = process.env.STOREFRONT_ADMIN_KEY;
  const localOnly = process.env.LOCAL_STOREFRONT_SHORT_KEY === "true" &&
    process.env.NODE_ENV !== "production" &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  if (!key || key.length < (localOnly ? 12 : 24)) return false;
  const expected = Buffer.from(`Bearer ${key}`);
  const received = Buffer.from(req.get("Authorization") || "");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function registerStorefrontSettings(app) {
  app.get("/api/storefront-settings", async (_req, res) => {
    try {
      res.json(publicSettings(await Settings.findOne(filter).lean()));
    } catch {
      res.status(503).json({ error: "Storefront settings are temporarily unavailable." });
    }
  });

  app.put("/api/storefront-settings", async (req, res) => {
    if (!hasStorefrontAdminKey(req)) {
      return res.status(401).json({ error: "A valid storefront settings key is required." });
    }
    const update = {};
    if (Object.hasOwn(req.body || {}, "shoppingGuides")) {
      const guides = req.body.shoppingGuides;
      if (!guides || typeof guides !== "object" || Array.isArray(guides) || !Object.keys(guides).length) {
        return res.status(400).json({ error: "Select a shopping guide to save." });
      }
      for (const [slug, guide] of Object.entries(guides)) {
        if (!guideSlugs.includes(slug)) return res.status(400).json({ error: "Unknown shopping guide." });
        const normalized = normalizeShoppingGuide(guide);
        if (!normalized) return res.status(400).json({ error: "Check the guide title, text, lists, and links." });
        update["shoppingGuides." + slug] = normalized;
      }
    }
    if (Object.hasOwn(req.body || {}, "filterCategories")) {
      const categories = req.body.filterCategories;
      if (!Array.isArray(categories) || categories.length > 500 ||
          categories.some((category) => typeof category !== "string" || !category.trim() || category.length > 150)) {
        return res.status(400).json({ error: "Invalid category selection." });
      }
      update.filterCategories = [...new Set(categories.map((category) => category.trim()))];
    }
    for (const [key, limit] of Object.entries(textLimits)) {
      if (!Object.hasOwn(req.body || {}, key)) continue;
      const value = req.body[key];
      if (typeof value !== "string" || value.trim().length > limit) {
        return res.status(400).json({ error: `Invalid value for ${key}.` });
      }
      update[key] = value.trim();
    }
    for (const field of ["heroImage", "heroMobileImage", "heroMobileImage2", "heroMobileImage3", "contactMapUrl", "contactMapEmbed"]) {
      if (!update[field]) continue;
      const url = URL.parse(update[field]);
      if (url?.protocol !== "https:" || url.username || url.password) {
        return res.status(400).json({ error: "Image and map links must be valid HTTPS URLs." });
      }
      if (field === "contactMapEmbed" &&
          (url.hostname !== "www.google.com" || !/^\/maps\/embed(?:\/v1\/\w+)?$/.test(url.pathname))) {
        return res.status(400).json({ error: "Use the Google Maps embed URL from Share → Embed a map." });
      }
    }
    if (update.contactEmail && !/^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]+$/.test(update.contactEmail)) {
      return res.status(400).json({ error: "Enter a valid public email address." });
    }
    for (const field of ["contactPhone", "contactWhatsApp"]) {
      if (update[field] && (!/^\+?[\d .()-]+$/.test(update[field]) ||
          !/^\d{8,15}$/.test(update[field].replace(/\D/g, "")))) {
        return res.status(400).json({ error: "Use a phone number with country code and 8–15 digits." });
      }
    }
    for (const key of toggles) {
      if (!Object.hasOwn(req.body || {}, key)) continue;
      if (typeof req.body[key] !== "boolean") {
        return res.status(400).json({ error: `Invalid value for ${key}.` });
      }
      update[key] = req.body[key];
    }
    if (!Object.keys(update).length) {
      return res.status(400).json({ error: "No settings were provided." });
    }
    try {
      const saved = await Settings.findOneAndUpdate(filter, { $set: update }, {
        upsert: true,
        new: true,
      }).lean();
      return res.json(publicSettings(saved));
    } catch {
      return res.status(503).json({ error: "Could not save storefront settings." });
    }
  });
}
