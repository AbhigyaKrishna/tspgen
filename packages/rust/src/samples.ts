import { rustString } from "./naming.js";
import { qualifySelf, type RustIR, type RustStruct } from "./transform/index.js";

export class NoSample extends Error {}

/** Generates schema-valid Rust sample expressions for `features.mocks`. */
export class Samples {
  private readonly structByName = new Map<string, RustStruct>();
  private readonly enumByName = new Map<string, RustIR["enums"][number]>();
  private readonly openEnumByName = new Map<string, RustIR["openEnums"][number]>();
  private readonly discByName = new Map<string, RustIR["discriminatedBases"][number]>();
  private readonly unionByName = new Map<string, RustIR["unions"][number]>();
  private readonly tupleByName = new Map<string, RustIR["tuples"][number]>();
  private readonly formByName = new Map<string, RustIR["forms"][number]>();
  private readonly bodyEnumByName = new Map<string, RustIR["responseBodyEnums"][number]>();

  constructor(
    private readonly ir: RustIR,
    private readonly modelsPath: string,
  ) {
    for (const s of ir.structs) {
      const k = s.subModule ? `self::${s.subModule}::${s.name}` : `self::${s.name}`;
      this.structByName.set(k, s);
    }
    for (const e of ir.enums) {
      const k = e.subModule ? `self::${e.subModule}::${e.name}` : `self::${e.name}`;
      this.enumByName.set(k, e);
    }
    for (const e of ir.openEnums) {
      const k = e.subModule ? `self::${e.subModule}::${e.name}` : `self::${e.name}`;
      this.openEnumByName.set(k, e);
    }
    for (const d of ir.discriminatedBases) {
      const k = d.subModule ? `self::${d.subModule}::${d.name}` : `self::${d.name}`;
      this.discByName.set(k, d);
    }
    for (const u of ir.unions) {
      const k = u.subModule ? `self::${u.subModule}::${u.name}` : `self::${u.name}`;
      this.unionByName.set(k, u);
    }
    for (const t of ir.tuples) {
      const k = t.subModule ? `self::${t.subModule}::${t.name}` : `self::${t.name}`;
      this.tupleByName.set(k, t);
    }
    for (const f of ir.forms) {
      this.formByName.set(`self::${f.name}`, f);
    }
    for (const b of ir.responseBodyEnums) {
      this.bodyEnumByName.set(`self::${b.name}`, b);
    }
  }

  expr(rustType: string, seen = new Set<string>()): string {
    const t = rustType.trim();
    if (t === "()") return "()";
    if (t === "bool") return "true";
    if (
      t === "i8" ||
      t === "i16" ||
      t === "i32" ||
      t === "i64" ||
      t === "u8" ||
      t === "u16" ||
      t === "u32" ||
      t === "u64"
    ) {
      return `1_${t}`;
    }
    if (t === "f32" || t === "f64") return `1.0_${t}`;
    if (t === "::std::string::String") return `::std::string::String::from("sample")`;
    if (t === "::std::vec::Vec<u8>") return `b"sample".to_vec()`;
    if (t === "::serde_json::Value") return `::serde_json::json!({})`;
    if (t === "::uuid::Uuid") return `::uuid::Uuid::nil()`;
    if (t === "::chrono::DateTime<::chrono::Utc>") return `::chrono::DateTime::UNIX_EPOCH`;
    if (t === "::chrono::DateTime<::chrono::FixedOffset>") {
      return `::chrono::DateTime::parse_from_rfc3339("2025-01-01T00:00:00Z").unwrap()`;
    }
    if (t === "::chrono::NaiveDate") return `::chrono::NaiveDate::from_ymd_opt(2025, 1, 1).unwrap()`;
    if (t === "::chrono::NaiveTime") return `::chrono::NaiveTime::from_hms_opt(0, 0, 0).unwrap()`;
    if (t === "self::runtime::BigInt") return `${this.modelsPath}::runtime::BigInt::new("1")`;
    if (t === "self::runtime::Decimal") return `${this.modelsPath}::runtime::Decimal::new("1.0")`;
    if (t === "self::runtime::ApiFile") {
      return `${this.modelsPath}::runtime::ApiFile::new("sample.bin", "application/octet-stream", b"sample".to_vec())`;
    }

    if (t.startsWith("::std::option::Option<") && t.endsWith(">")) {
      return "::std::option::Option::None";
    }
    if (t.startsWith("self::runtime::OptionalValue<") && t.endsWith(">")) {
      return `${this.modelsPath}::runtime::OptionalValue::Absent`;
    }
    if (t.startsWith("::std::boxed::Box<") && t.endsWith(">")) {
      const inner = t.slice("::std::boxed::Box<".length, -1);
      return `::std::boxed::Box::new(${this.expr(inner, seen)})`;
    }
    if (t.startsWith("::std::vec::Vec<") && t.endsWith(">")) {
      return "::std::vec::Vec::new()";
    }
    if (t.startsWith("::std::collections::BTreeMap<") && t.endsWith(">")) {
      return "::std::collections::BTreeMap::new()";
    }

    const base = t.includes("<") ? t.slice(0, t.indexOf("<")) : t;
    const q = qualifySelf(t, this.modelsPath);

    const en = this.enumByName.get(base);
    if (en) {
      if (en.members.length === 0) throw new NoSample(`empty enum ${en.name}`);
      return `${q}::${en.members[0].name}`;
    }

    const oe = this.openEnumByName.get(base);
    if (oe) {
      const v = oe.members[0]?.value ?? "sample";
      return `${q}::from(${rustString(v)})`;
    }

    const db = this.discByName.get(base);
    if (db) {
      if (seen.has(base)) throw new NoSample(`recursive discriminated base ${db.name}`);
      if (db.variants.length === 0) throw new NoSample(`empty discriminated base ${db.name}`);
      const next = new Set(seen);
      next.add(base);
      const v = db.variants[0];
      const inner = this.expr(v.typeName, next);
      return `${q}::${v.variantName}(${v.boxed ? `::std::boxed::Box::new(${inner})` : inner})`;
    }

    const un = this.unionByName.get(base);
    if (un) {
      if (seen.has(base)) throw new NoSample(`recursive union ${un.name}`);
      if (un.variants.length === 0) throw new NoSample(`empty union ${un.name}`);
      const next = new Set(seen);
      next.add(base);
      const v = un.variants[0];
      const inner = this.expr(v.type, next);
      return `${q}::${v.variantName}(${v.boxed ? `::std::boxed::Box::new(${inner})` : inner})`;
    }

    const tp = this.tupleByName.get(base);
    if (tp) {
      if (seen.has(base)) throw new NoSample(`recursive tuple ${tp.name}`);
      const next = new Set(seen);
      next.add(base);
      const fields = tp.items.map((it) => {
        const val = this.expr(it.type, next);
        return `${it.name}: ${it.boxed ? `::std::boxed::Box::new(${val})` : val}`;
      });
      return `${q} { ${fields.join(", ")} }`;
    }

    const fm = this.formByName.get(base);
    if (fm) {
      const fields = fm.parts.map((p) => {
        const val = p.multi
          ? "::std::vec::Vec::new()"
          : p.optional
            ? "::std::option::Option::None"
            : this.expr(p.elementType, seen);
        return `${p.field}: ${val}`;
      });
      return `${q} { ${fields.join(", ")} }`;
    }

    const be = this.bodyEnumByName.get(base);
    if (be && be.variants.length > 0) {
      const v = be.variants[0];
      if (v.type === "()") return `${q}::${v.variantName}`;
      return `${q}::${v.variantName}(${this.expr(v.type, seen)})`;
    }

    const st = this.structByName.get(base);
    if (st) {
      if (seen.has(base)) throw new NoSample(`recursive struct ${st.name}`);
      const next = new Set(seen);
      next.add(base);
      const genericArgs = parseGenericArgs(t);
      const subst = new Map<string, string>();
      st.typeParameters.forEach((tpName, idx) => {
        if (genericArgs[idx]) subst.set(tpName, genericArgs[idx]);
      });

      const fieldInits: string[] = [];
      for (const f of st.fields) {
        let fType = f.type;
        for (const [k, v] of subst.entries()) {
          fType = fType.replaceAll(new RegExp(`\\b${k}\\b`, "g"), v);
        }
        let expr: string;
        if (f.optionalPresence) {
          expr = `${this.modelsPath}::runtime::OptionalValue::Absent`;
        } else if (f.optional || f.nullable) {
          expr = "::std::option::Option::None";
        } else if (f.defaultExpr) {
          const def = qualifySelf(f.defaultExpr, this.modelsPath);
          expr = f.boxed ? `::std::boxed::Box::new(${def})` : def;
        } else if (f.literalValue) {
          const lit = this.literalExpr(f.literalValue, f.innerType);
          expr = f.boxed ? `::std::boxed::Box::new(${lit})` : lit;
        } else {
          expr = this.expr(fType, next);
        }
        fieldInits.push(`${f.name}: ${expr}`);
      }
      if (st.additionalProperties) {
        fieldInits.push("additional_properties: ::std::collections::BTreeMap::new()");
      }
      if (st.allowExtra) {
        fieldInits.push("extra_properties: ::std::collections::BTreeMap::new()");
      }
      const ctorPath = qualifySelf(base, this.modelsPath);
      return `${ctorPath} { ${fieldInits.join(", ")} }`;
    }

    throw new NoSample(`type '${t}'`);
  }

  private literalExpr(
    lit: { kind: "string" | "number" | "boolean" | "null"; text: string },
    innerType: string,
  ): string {
    if (lit.kind === "string") return `::std::string::String::from(${rustString(lit.text)})`;
    if (lit.kind === "boolean") return lit.text;
    if (lit.kind === "null") return "::serde_json::Value::Null";
    if (innerType === "self::runtime::BigInt")
      return `${this.modelsPath}::runtime::BigInt::new(${rustString(lit.text)})`;
    if (innerType === "f64") return lit.text.includes(".") ? `${lit.text}_f64` : `${lit.text}.0_f64`;
    return `${lit.text}_${innerType}`;
  }
}

function parseGenericArgs(t: string): string[] {
  const start = t.indexOf("<");
  const end = t.lastIndexOf(">");
  if (start < 0 || end <= start) return [];
  const inner = t.slice(start + 1, end);
  const args: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of inner) {
    if (ch === "<") depth++;
    else if (ch === ">") depth--;
    else if (ch === "," && depth === 0) {
      args.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) args.push(cur.trim());
  return args;
}
