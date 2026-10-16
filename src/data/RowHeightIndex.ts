/** Prefix sums for variable-height virtual rows. Updates and lookups are O(log n). */
export class RowHeightIndex {
  private values: number[] = [];
  private tree: number[] = [0, 0];
  private capacity = 1;
  get length() { return this.values.length; }
  get total() { return this.offset(this.length); }

  append(value: number): void {
    if (this.length === this.capacity) {
      this.capacity *= 2;
      this.tree = new Array(this.capacity + 1).fill(0);
      this.values.forEach((height, index) => this.add(index, height));
    }
    this.values.push(value);
    this.add(this.length - 1, value);
  }

  set(index: number, value: number): void {
    const delta = value - this.values[index];
    this.values[index] = value;
    this.add(index, delta);
  }

  private add(index: number, delta: number): void {
    for (let cursor = index + 1; cursor <= this.capacity; cursor += cursor & -cursor) this.tree[cursor] += delta;
  }

  offset(end: number): number {
    let result = 0;
    for (let cursor = Math.min(end, this.length); cursor > 0; cursor -= cursor & -cursor) result += this.tree[cursor];
    return result;
  }

  indexAt(offset: number): number {
    let index = 0;
    let sum = 0;
    for (let step = this.capacity; step > 0; step >>= 1) {
      const next = index + step;
      if (next <= this.length && sum + this.tree[next] <= offset) {
        sum += this.tree[next];
        index = next;
      }
    }
    return index;
  }
}
