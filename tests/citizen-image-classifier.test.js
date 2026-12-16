import assert from "node:assert/strict";
import test from "node:test";
import {classifyCitizenImage, imageDimensions, stripExif, validateClassification} from "../server/citizen-image-classifier.js";

test("accepts only an existing complaint category", () => {
  const accepted = validateClassification({category_id: "water_sewer", detected_issue: "Standing water at a drain", certainty: "medium", reason: "A drain and pooled water are visible", requires_manual_review: false});
  assert.equal(accepted.category_id, "water_sewer");
  assert.equal(accepted.requires_manual_review, false);
  assert.equal(validateClassification({category_id: "invented_category", detected_issue: "Road damage", certainty: "high", reason: "A crack is visible"}), null);
});

test("routes unknown suggestions to manual review", () => {
  const result = validateClassification({category_id: "unknown", detected_issue: "Unclear object", certainty: "low", reason: "The image does not clearly show a civic issue", requires_manual_review: false});
  assert.equal(result.category_id, null);
  assert.equal(result.requires_manual_review, true);
});

test("reads PNG dimensions and strips only JPEG EXIF segments", () => {
  const png = Buffer.alloc(24); png.write("\x89PNG\r\n\x1a\n", 0, "binary"); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  assert.deepEqual(imageDimensions(png, "image/png"), {width: 640, height: 480});
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0xff, 0xd9]);
  assert.deepEqual(stripExif(jpeg, "image/jpeg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
});

test("returns a constrained Gemini suggestion from a provider response", async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-key";
  const png = Buffer.alloc(24); png.write("\x89PNG\r\n\x1a\n", 0, "binary"); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  const result = await classifyCitizenImage({buffer: png, mimeType: "image/png", fetchImpl: async (url, options) => {
    assert.match(url, /generativelanguage\.googleapis\.com/);
    const body = JSON.parse(options.body);
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.ok(body.generationConfig.responseSchema.properties.category_id.enum.includes("waste_management"));
    return {ok: true, json: async () => ({candidates: [{content: {parts: [{text: JSON.stringify({category_id: "waste_management", detected_issue: "Overflowing bin", certainty: "high", reason: "A full waste bin is visible", requires_manual_review: false})}]}}]})};
  }});
  if (previousKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = previousKey;
  assert.equal(result.available, true);
  assert.equal(result.classification.category_id, "waste_management");
});
