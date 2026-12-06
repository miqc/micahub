import assert from "node:assert/strict";
import { test } from "node:test";

import { buildNavMarkers, previewOf } from "../src/lib/nav.ts";

const messages = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    text: `Mensagem ${index}`,
  }));

test("conversa curta mantém um marcador por mensagem", () => {
  const markers = buildNavMarkers(messages(5));
  assert.equal(markers.length, 5);
  assert.ok(markers.every((marker) => marker.kind === "message"));
  assert.deepEqual(
    markers.map((marker) => (marker.kind === "message" ? marker.id : null)),
    ["m0", "m1", "m2", "m3", "m4"],
  );
});

test("limite individual preserva as mensagens mais recentes", () => {
  const markers = buildNavMarkers(messages(20));
  assert.equal(markers.length, 20);
  assert.ok(markers.every((marker) => marker.kind === "message"));

  const over = buildNavMarkers(messages(25));
  assert.equal(over.length, 22);
  const last = over[over.length - 1];
  assert.equal(last.kind, "message");
  assert.equal(last.kind === "message" ? last.id : null, "m24");
  assert.deepEqual(
    over.filter((marker) => marker.kind === "group").map((marker) => marker.count),
    [3, 2],
  );
});

test("uma única mensagem excedente não vira grupo de um", () => {
  const markers = buildNavMarkers(messages(21));
  assert.equal(markers.length, 21);
  assert.ok(markers.every((marker) => marker.kind === "message"));
});

test("conversa extensa fica limitada e não perde mensagens", () => {
  const markers = buildNavMarkers(messages(100));
  assert.equal(markers.length, 26);
  const covered = markers.flatMap((marker) =>
    marker.kind === "message" ? [marker.id] : marker.items.map((item) => item.id),
  );
  assert.equal(covered.length, 100);
  assert.deepEqual(new Set(covered).size, 100);
  assert.deepEqual(covered, messages(100).map((message) => message.id));
  const groups = markers.filter((marker) => marker.kind === "group");
  assert.equal(groups.length, 6);
  for (const group of groups) {
    assert.ok(group.kind === "group" && group.count >= 1);
  }
});

test("prévia achata espaços e corta textos longos", () => {
  assert.equal(previewOf("  olá\n\nmundo  "), "olá mundo");
  const long = previewOf("a".repeat(400));
  assert.equal(long.length, 161);
  assert.ok(long.endsWith("…"));
});
