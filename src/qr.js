import { randomBytes } from 'node:crypto';
import { db } from './db.js';

// 동적 QR: 짧은 유효시간 + 일회성(used_at) 으로 캡처 재사용 방지
export const DEFAULT_TTL_SECONDS = 30;

/** 현장(site)용 동적 QR 토큰 발급 */
export function issueToken(siteId, ttlSeconds = DEFAULT_TTL_SECONDS) {
  const token = randomBytes(18).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  db.prepare(
    `INSERT INTO qr_tokens (token, site_id, expires_at) VALUES (?, ?, ?)`
  ).run(token, siteId, expiresAt);
  return { token, siteId, expiresAt, ttlSeconds };
}

/**
 * 토큰 검증(소비하지 않음). 반환: { ok, reason?, row? }
 * reason: NOT_FOUND | WRONG_SITE | EXPIRED | ALREADY_USED
 */
export function inspectToken(token, siteId, now = new Date()) {
  const row = db.prepare(`SELECT * FROM qr_tokens WHERE token = ?`).get(token);
  if (!row) return { ok: false, reason: 'NOT_FOUND' };
  if (siteId != null && row.site_id !== Number(siteId))
    return { ok: false, reason: 'WRONG_SITE', row };
  if (row.used_at) return { ok: false, reason: 'ALREADY_USED', row };
  if (new Date(row.expires_at) < now) return { ok: false, reason: 'EXPIRED', row };
  return { ok: true, row };
}

/**
 * 토큰 검증 + 일회성 소비(원자적). 캡처 후 재사용/동시요청 방지.
 * 반환: { ok, reason?, row? }
 */
export function consumeToken(token, siteId, employeeId, now = new Date()) {
  const tx = db.transaction(() => {
    const check = inspectToken(token, siteId, now);
    if (!check.ok) return check;
    const res = db
      .prepare(
        `UPDATE qr_tokens SET used_at = ?, used_by = ?
         WHERE token = ? AND used_at IS NULL`
      )
      .run(now.toISOString(), employeeId, token);
    if (res.changes === 0) return { ok: false, reason: 'ALREADY_USED', row: check.row };
    return { ok: true, row: check.row };
  });
  return tx();
}
