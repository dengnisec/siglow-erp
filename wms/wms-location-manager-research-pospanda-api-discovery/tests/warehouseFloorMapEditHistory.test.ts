import { describe, expect, it } from "vitest";
import { WarehouseMapEditHistory } from "../src/services/warehouseFloorMap/index.js";

describe("WarehouseMapEditHistory", () => {
  it("starts with no undo/redo available", () => {
    const history = new WarehouseMapEditHistory<number>();
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });

  it("undo returns the previous snapshot and enables redo", () => {
    const history = new WarehouseMapEditHistory<string>();
    history.push("state-1");
    history.push("state-2");

    const undone = history.undo("state-3");
    expect(undone).toBe("state-2");
    expect(history.canRedo()).toBe(true);
  });

  it("redo returns the snapshot that was undone", () => {
    const history = new WarehouseMapEditHistory<string>();
    history.push("state-1");
    history.undo("state-2");
    const redone = history.redo("state-1");
    expect(redone).toBe("state-2");
  });

  it("pushing a new change clears the redo stack", () => {
    const history = new WarehouseMapEditHistory<string>();
    history.push("state-1");
    history.undo("state-2");
    expect(history.canRedo()).toBe(true);

    history.push("state-3");
    expect(history.canRedo()).toBe(false);
  });

  it("caps the undo stack at the configured limit", () => {
    const history = new WarehouseMapEditHistory<number>(3);
    history.push(1);
    history.push(2);
    history.push(3);
    history.push(4);
    expect(history.undoSize()).toBe(3);

    // Oldest entry (1) should have been evicted.
    let current = 5;
    current = history.undo(current) ?? current;
    current = history.undo(current) ?? current;
    current = history.undo(current) ?? current;
    expect(current).toBe(2);
    expect(history.canUndo()).toBe(false);
  });

  it("undo/redo on an empty stack returns undefined and does not throw", () => {
    const history = new WarehouseMapEditHistory<number>();
    expect(history.undo(1)).toBeUndefined();
    expect(history.redo(1)).toBeUndefined();
  });

  it("clear() resets both stacks", () => {
    const history = new WarehouseMapEditHistory<number>();
    history.push(1);
    history.undo(2);
    history.clear();
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });

  it("rejects a non-positive-integer limit", () => {
    expect(() => new WarehouseMapEditHistory<number>(0)).toThrow();
    expect(() => new WarehouseMapEditHistory<number>(-1)).toThrow();
  });
});
