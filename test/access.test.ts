import { describe, expect, it } from "vitest";
import { ALL_POWERS, canManage, effective, whyNotGrant, type Actor } from "../src/shared/access";

const owner: Actor = { id: "o", role: "owner", powers: ALL_POWERS };
const admin: Actor = { id: "a", role: "admin", powers: ["people.manage", "board.view", "hours.view"] };
const lead: Actor = { id: "l", role: "staff", powers: ["people.manage", "board.view"] };
const staff: Actor = { id: "s", role: "staff", powers: [] };

describe("who can do what", () => {
  it("staff can never hold hours, even if the database says so", () => {
    expect(effective("staff", ["hours.view", "hours.edit", "board.view"])).toEqual(["board.view"]);
  });
  it("nobody can grant what they do not hold", () => {
    expect(whyNotGrant(admin, "staff", ["board.view"])).toBeNull();
    expect(whyNotGrant(admin, "staff", ["place.manage"])).toMatch(/allowed to do yourself/);
    expect(whyNotGrant(owner, "staff", ["hours.view"])).toMatch(/owners and admins only/);
  });
  it("only owners make admins", () => {
    expect(whyNotGrant(admin, "admin", [])).toMatch(/Only an owner/);
    expect(whyNotGrant(owner, "admin", ["hours.view"])).toBeNull();
  });
  it("nobody can take over someone stronger, or edit themselves", () => {
    expect(canManage(admin, owner)).toBe(false);
    expect(canManage(admin, admin)).toBe(false);
    expect(canManage(lead, { ...staff, powers: ["place.manage"] })).toBe(false);
    expect(canManage(lead, staff)).toBe(true);
    expect(canManage(staff, lead)).toBe(false);
  });
});
