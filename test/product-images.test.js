"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const projectRoot = path.resolve(__dirname, "..");
const products = require("../js/products.js");

test("each product uses its own locally served PURE ROOTS image", () => {
  const imagePaths = products.map(({ image }) => image);

  assert.equal(new Set(imagePaths).size, products.length);
  for (const product of products) {
    assert.match(product.image, /^assets\/products\/[\w-]+\.svg$/);
    const image = fs.readFileSync(path.join(projectRoot, product.image), "utf8");
    assert.match(image, /PURE ROOTS/);
    assert.ok(!image.includes(product.name), `${product.name} should remain HTML text, not be baked into its image`);
    assert.doesNotMatch(image.toLowerCase(), /curology|act\+acre/);
  }
});

test("category and editorial images are local PURE ROOTS artwork", () => {
  const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
  const imagePaths = [...html.matchAll(/src="(assets\/(?:categories|brand)\/[\w-]+\.svg)"/g)].map((match) => match[1]);
  const categoryPaths = imagePaths.filter((image) => image.startsWith("assets/categories/"));

  assert.equal(categoryPaths.length, 6);
  assert.equal(new Set(categoryPaths).size, categoryPaths.length);
  for (const category of ["cleanser", "serum", "moisturizer", "toner", "sunscreen", "kit"]) {
    assert.match(html, new RegExp(`data-search-category="${category}"[\\s\\S]*?src="assets/categories/${category}\\.svg"`));
  }
  for (const imagePath of imagePaths) {
    const image = fs.readFileSync(path.join(projectRoot, imagePath), "utf8");
    assert.match(image, /PURE ROOTS/);
  }
  assert.doesNotMatch(html.toLowerCase(), /curology|act\+acre/);
});
