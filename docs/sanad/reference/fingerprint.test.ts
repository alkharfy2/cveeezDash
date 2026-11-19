import { test } from "node:test";
import assert from "node:assert/strict";
import { jobFingerprint, normalizeCompany } from "./fingerprint.ts";

const base = {
  title: "Senior Accountant",
  market: "SA" as const,
  city: "Riyadh",
  postedAt: new Date("2026-11-16T09:00:00Z"),
  source: "jsearch",
  sourceJobId: "a1",
};

test("same employer written differently across sources -> same job", () => {
  const a = jobFingerprint({ ...base, company: "Almarai Company" });
  const b = jobFingerprint({ ...base, company: "ALMARAI Co.", source: "bayt", sourceJobId: "b7" });
  assert.equal(a, b);
});

test("Arabic legal forms, hamza and the definite article are normalised", () => {
  assert.equal(normalizeCompany("شركة المراعي").key, normalizeCompany("مراعي ش.م.م").key);
  assert.equal(normalizeCompany("أكاديمية النور").key, normalizeCompany("اكاديمية النور").key);
});

test("confidential employers are never merged across sources", () => {
  const a = jobFingerprint({ ...base, company: "Confidential" });
  const b = jobFingerprint({ ...base, company: "Confidential", source: "tanqeeb", sourceJobId: "t9" });
  const c = jobFingerprint({ ...base, company: "شركة كبرى" , source: "wuzzuf", sourceJobId: "w3" });
  assert.notEqual(a, b);
  assert.notEqual(b, c);
  assert.equal(normalizeCompany("شركة كبرى").confidential, true);
});

test("same title in another city is a different opening", () => {
  const riyadh = jobFingerprint({ ...base, company: "Almarai" });
  const jeddah = jobFingerprint({ ...base, company: "Almarai", city: "Jeddah" });
  assert.notEqual(riyadh, jeddah);
});

test("a re-opened role weeks later is not blocked forever", () => {
  const nov = jobFingerprint({ ...base, company: "Almarai" });
  const jan = jobFingerprint({ ...base, company: "Almarai", postedAt: new Date("2027-01-20T09:00:00Z") });
  assert.notEqual(nov, jan);
});

test("no concatenation collisions", () => {
  const a = jobFingerprint({ ...base, company: "ab", title: "c" });
  const b = jobFingerprint({ ...base, company: "a", title: "bc" });
  assert.notEqual(a, b);
});
