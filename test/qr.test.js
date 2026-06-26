import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 격리된 임시 DB 사용
process.env.DB_PATH = join(tmpdir(), `rights-qr-test-${process.pid}.db`);

let db, issueToken, inspectToken, consumeToken;

before(async () => {
  ({ db } = await import('../src/db.js'));
  ({ issueToken, inspectToken, consumeToken } = await import('../src/qr.js'));
  db.prepare(`INSERT INTO sites (id, name, latitude, longitude) VALUES (1, 'T', 0, 0)`).run();
  db.prepare(`INSERT INTO employees (id, employee_no, name) VALUES (1, 'E1', '테스트')`).run();
});

test('발급된 토큰은 유효', () => {
  const { token } = issueToken(1, 30);
  assert.equal(inspectToken(token, 1).ok, true);
});

test('만료된 토큰은 거부', () => {
  const { token } = issueToken(1, -10); // 이미 만료
  const r = inspectToken(token, 1);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'EXPIRED');
});

test('잘못된 현장 토큰은 거부', () => {
  const { token } = issueToken(1, 30);
  assert.equal(inspectToken(token, 999).reason, 'WRONG_SITE');
});

test('일회성 소비: 캡처 재사용 방지', () => {
  const { token } = issueToken(1, 30);
  assert.equal(consumeToken(token, 1, 1).ok, true);
  const second = consumeToken(token, 1, 1);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'ALREADY_USED');
});

test('존재하지 않는 토큰은 거부', () => {
  assert.equal(consumeToken('nope', 1, 1).reason, 'NOT_FOUND');
});
