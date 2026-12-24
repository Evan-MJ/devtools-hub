#!/usr/bin/env node
const title = "Free Dev Tools for JSON, PDF, Image & AI | DevTools Hub";
const length = title.length;
console.log(`Title length: ${length} characters`);
if (length <= 60) {
  console.log("✅ Title length is within limit (≤60 characters)");
} else {
  console.log(`❌ Title length exceeds limit (${length} > 60 characters)`);
}