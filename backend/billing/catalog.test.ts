import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSelectablePlanCode, publicPlans } from "./catalog.js";

describe("billing plan availability", () => {
  it("allows Starter and marks higher tiers as coming soon", () => {
    const plans = publicPlans();
    const starter = plans.find((plan) => plan.code === "starter");
    const growth = plans.find((plan) => plan.code === "growth");
    const business = plans.find((plan) => plan.code === "business");

    assert.equal(isSelectablePlanCode("starter"), true);
    assert.equal(isSelectablePlanCode("growth"), false);
    assert.equal(isSelectablePlanCode("business"), false);
    assert.equal(starter?.selectable, true);
    assert.equal(starter?.comingSoon, false);
    assert.equal(growth?.selectable, false);
    assert.equal(growth?.comingSoon, true);
    assert.equal(business?.selectable, false);
    assert.equal(business?.comingSoon, true);
  });
});
