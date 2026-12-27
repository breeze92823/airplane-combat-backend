// The players collection in memory: only the MongoDB operators saves.ts uses, each call atomic, as in
// the real one. Anything else throws instead of passing quietly.
type Doc = Record<string, any>;

export class FakePlayers {
  docs = new Map<string, Doc>();
  broken = false; // the database does not answer
  loseAnswers = 0; // so many writes arrive but their answer does not
  delay = 0; // ms

  private matches(doc: Doc, filter: Doc): boolean {
    return Object.entries(filter).every(([path, want]) => {
      if (path === "$or") return want.some((f: Doc) => this.matches(doc, f));
      const [k, sub] = path.split(".");
      if (sub) return this.matches(doc[k] ?? {}, { [sub]: want });
      if (want === null) return doc[k] === undefined || doc[k] === null;
      if (Array.isArray(want)) return JSON.stringify(doc[k]) === JSON.stringify(want);
      if (want === null || typeof want !== "object") return doc[k] === want;
      return Object.entries(want).every(([op, x]: [string, any]) => {
        if (op === "$exists") return (doc[k] !== undefined) === x;
        if (op === "$gte") return doc[k] >= x;
        if (op === "$ne") return Array.isArray(doc[k]) ? !doc[k].includes(x) : doc[k] !== x;
        throw new Error(`operator ${op}`);
      });
    });
  }
  private change(root: Doc, update: Doc, fresh: boolean) {
    for (const [op, fields] of Object.entries(update)) {
      for (const [path, x] of Object.entries<any>(fields)) {
        const [top, sub] = path.split(".");
        if (sub && typeof (root[top] ??= {}) !== "object") throw new Error(`no object at ${top}`);
        const doc = sub ? root[top] : root;
        const k = sub ?? top;
        if (op === "$set") doc[k] = x;
        else if (op === "$unset") delete doc[k];
        else if (op === "$inc") doc[k] = (doc[k] ?? 0) + x;
        else if (op === "$max") doc[k] = Math.max(doc[k] ?? -Infinity, x);
        else if (op === "$setOnInsert") { if (fresh) doc[k] = x; }
        else if (op === "$push") doc[k] = x?.$each ? [...(doc[k] ?? []), ...x.$each].slice(x.$slice) : [...(doc[k] ?? []), x];
        else throw new Error(`operator ${op}`);
      }
    }
  }
  private async reach() {
    await new Promise((r) => setTimeout(r, this.delay));
    if (this.broken) throw new Error("fake database is away");
  }
  private duplicate() {
    return Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
  }

  async findOne(filter: Doc) {
    await this.reach();
    const doc = this.docs.get(filter._id);
    return doc && this.matches(doc, filter) ? structuredClone(doc) : null;
  }
  async insertOne(doc: Doc) {
    await this.reach();
    if (this.docs.has(doc._id)) throw this.duplicate();
    this.docs.set(doc._id, structuredClone(doc));
  }
  async findOneAndUpdate(filter: Doc, update: Doc, opts: Doc = {}) {
    await this.reach();
    let doc = this.docs.get(filter._id);
    if (doc && !this.matches(doc, filter)) {
      if (opts.upsert) throw this.duplicate();
      return null;
    }
    if (!doc && !opts.upsert) return null;
    const fresh = !doc;
    if (fresh) this.docs.set(filter._id, (doc = { _id: filter._id }));
    this.change(doc, update, fresh);
    if (this.loseAnswers > 0 && this.loseAnswers--) throw new Error("answer lost");
    return structuredClone(doc);
  }
  async updateOne(filter: Doc, update: Doc) {
    await this.reach();
    const doc = this.docs.get(filter._id);
    if (!doc || !this.matches(doc, filter)) return { modifiedCount: 0 };
    this.change(doc, update, false);
    return { modifiedCount: 1 };
  }
}
