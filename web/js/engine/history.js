// Undo / redo stack. Entries own the data needed to revert themselves.
import { Emitter } from '../core/events.js';

export class History extends Emitter {
  constructor({ maxSteps = 80, maxBytes = 900 * 1024 * 1024 } = {}) {
    super();
    this.undoStack = []; this.redoStack = [];
    this.maxSteps = maxSteps; this.maxBytes = maxBytes;
    this.bytes = 0;
    this.suspended = 0;
  }
  push(entry) {
    if (this.suspended) return;
    const top = this.undoStack[this.undoStack.length - 1];
    // coalesce repeated slider edits of the same property into one step
    if (entry.coalesce && top && top.coalesce === entry.coalesce && performance.now() - top.time < 1500) {
      top.redo = entry.redo; top.time = performance.now();
      this.redoStack = [];
      this.emit('change');
      return;
    }
    entry.time = performance.now();
    entry.bytes = entry.bytes || 256;
    this.undoStack.push(entry);
    this.bytes += entry.bytes;
    for (const e of this.redoStack) this.bytes -= e.bytes;
    this.redoStack = [];
    while (this.undoStack.length > this.maxSteps || (this.bytes > this.maxBytes && this.undoStack.length > 1)) {
      const old = this.undoStack.shift();
      this.bytes -= old.bytes;
    }
    this.emit('change');
  }
  undo() {
    const e = this.undoStack.pop();
    if (!e) return false;
    this.suspended++;
    try { e.undo(); } finally { this.suspended--; }
    this.redoStack.push(e);
    this.emit('change', 'undo', e);
    return true;
  }
  redo() {
    const e = this.redoStack.pop();
    if (!e) return false;
    this.suspended++;
    try { e.redo(); } finally { this.suspended--; }
    this.undoStack.push(e);
    this.emit('change', 'redo', e);
    return true;
  }
  clear() { this.undoStack = []; this.redoStack = []; this.bytes = 0; this.emit('change'); }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  peekUndo() { return this.undoStack[this.undoStack.length - 1]; }
  peekRedo() { return this.redoStack[this.redoStack.length - 1]; }
}
