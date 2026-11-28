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
const schema = new mongoose.Schema({
  _id: String,
  filterCategories: { type: [String], default: undefined },
  ...Object.fromEntries(Object.keys(textLimits).map((key) => [key, String])),
  ...Object.fromEntries(toggles.map((key) => [key, Boolean])),
});
const Settings = mongoose.model("StorefrontSettings", schema);
const filter = { _id: "storefront" };
const fields = [...Object.keys(textLimits), ...toggles, "filterCategories"];

function publicSettings(document) {
  return Object.fromEntries(fields.filter((key) => document?.[key] !== undefined)
    .map((key) => [key, document[key]]));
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
