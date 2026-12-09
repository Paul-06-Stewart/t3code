import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import type { RawElement } from "./collect.ts";

export interface Span {
  file: string;
  startLine: number;
  col: number;
  endLine: number;
  openTagEndLine: number;
}

export interface IndexedElement {
  readonly eid: string;
  readonly index: number;
  readonly tag: string;
  readonly role: string | null;
  readonly name: string | null;
  readonly testId: string | null;
  readonly rect: RawElement["rect"];
  readonly textHash: string;
  readonly styleHash: string;
  readonly source: Span | null;
  readonly calls: Span[];
  readonly classes: string[];
  readonly dataKeys: string[];
}

const sha1 = (text: string) =>
  NodeCrypto.createHash("sha1").update(text).digest("hex").slice(0, 12);

export function parseSpan(value: string | null): Span | null {
  if (!value) return null;
  const match = /^(.*):(\d+):(\d+)-(\d+):(\d+)$/.exec(value);
  if (!match) return null;
  return {
    file: match[1]!,
    startLine: Number(match[2]),
    col: Number(match[3]),
    endLine: Number(match[4]),
    openTagEndLine: Number(match[5]),
  };
}

export const spanKey = (span: Span) =>
  `${span.file}:${span.startLine}:${span.col}-${span.endLine}:${span.openTagEndLine}`;

/** eid = hash of the stamp plus its occurrence number, so it is stable between captures of one SHA. */
export function indexElements(raw: ReadonlyArray<RawElement>): IndexedElement[] {
  const seen = new Map<string, number>();
  return raw.map((el) => {
    const stamp = `${el.src ?? ""}|${el.call ?? ""}`;
    const occurrence = seen.get(stamp) ?? 0;
    seen.set(stamp, occurrence + 1);
    const call = parseSpan(el.call);
    return {
      eid: sha1(`${stamp}#${occurrence}`),
      index: el.index,
      tag: el.tag,
      role: el.role,
      name: el.name,
      testId: el.testId,
      rect: el.rect,
      textHash: sha1(el.text),
      styleHash: sha1(el.style),
      source: parseSpan(el.src),
      calls: call ? [call] : [],
      classes: el.classes,
      dataKeys: el.dataKeys,
    };
  });
}

/** gzip of newline-delimited ElementRecord JSON. */
export function encodeIndex(elements: ReadonlyArray<IndexedElement>): Uint8Array {
  const lines = elements.map(({ index: _index, ...record }) => JSON.stringify(record));
  return NodeZlib.gzipSync(`${lines.join("\n")}\n`, { level: 9 });
}
