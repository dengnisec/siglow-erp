/**
 * Stage 17.2: generic in-memory undo/redo stack for warehouse map editing.
 * Framework-agnostic — the UI owns calling push() after each committed
 * change and undo()/redo() on keyboard shortcuts, storing the returned
 * snapshot back into its own state.
 */
export class WarehouseMapEditHistory<T> {
  private undoStack: T[] = [];
  private redoStack: T[] = [];

  constructor(private readonly limit: number = 50) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error("history limit must be a positive integer");
    }
  }

  /** Records `snapshot` as the new undo point and clears the redo stack. */
  push(snapshot: T): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Pops the last undo snapshot, pushes `current` onto the redo stack, and returns the popped snapshot. */
  undo(current: T): T | undefined {
    const previous = this.undoStack.pop();
    if (previous === undefined) return undefined;
    this.redoStack.push(current);
    return previous;
  }

  /** Pops the last redo snapshot, pushes `current` back onto the undo stack, and returns the popped snapshot. */
  redo(current: T): T | undefined {
    const next = this.redoStack.pop();
    if (next === undefined) return undefined;
    this.undoStack.push(current);
    return next;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  undoSize(): number {
    return this.undoStack.length;
  }

  redoSize(): number {
    return this.redoStack.length;
  }
}
