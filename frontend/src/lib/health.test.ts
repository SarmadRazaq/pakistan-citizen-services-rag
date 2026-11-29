import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { componentDetail, serviceState } from "./health.ts";

const c = (name: string, ok: boolean, required = true) => ({ name, ok, required });

describe("serviceState", () => {
  it("is checking before the first answer", () => assert.equal(serviceState(null), "checking"));
  it("is working when every required component is ok, even if status is degraded", () => {
    assert.equal(serviceState({ status: "degraded", components: [c("db", true), c("ollama", false, false), c("reranker", false, false)] }), "working");
  });
  it("has problems when a required component fails", () => {
    assert.equal(serviceState({ status: "unavailable", components: [c("db", false), c("ollama", true, false)] }), "problems");
  });
  it("has problems when the backend is unreachable", () => {
    assert.equal(serviceState({ status: "unreachable", components: [] }), "problems");
  });
  it("falls back to the overall status with no components", () => {
    assert.equal(serviceState({ status: "ok", components: [] }), "working");
    assert.equal(serviceState({ status: "unavailable", components: [] }), "problems");
  });
});

describe("componentDetail", () => {
  it("lists each component and marks optional ones", () => {
    assert.equal(componentDetail([{ name: "db", ok: true }, { name: "reranker", ok: false, required: false, detail: "warming up" }]), "db: ok\nreranker: down (optional), warming up");
  });
});
