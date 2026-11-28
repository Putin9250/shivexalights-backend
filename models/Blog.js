
import mongoose from "mongoose";

const BlogSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    slug: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    excerpt: String,
    content: { type: String, required: true },
    coverImg: String,
    author: {
      type: String,
      default: "Shivexa Lighting Editorial",
    },
    tags: [String],
    relatedProducts: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Product" }],
      validate: ids => ids.length <= 8 && new Set(ids.map(String)).size === ids.length,
    },
    isPublished: { type: Boolean, default: true },

    seoTitle: { type: String, default: "" },
    seoDescription: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.model("Blog", BlogSchema);
