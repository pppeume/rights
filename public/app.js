const STATUS_LABELS = {
  new: '신규', reviewing: '확인 중', employee_requested: '직원 확인 요청',
  payroll_review: '급여 검토', labor_review: '노무 검토', done: '완료',
};
const NEXT = ['new', 'reviewing', 'employee_requested', 'payroll_review', 'labor_review', 'done'];

const api = (p, opts) => fetch(p, opts).then((r) => r.json());
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function rows(list) {
  if (!list || !list.length) return '<div class="empty">해당 항목 없음 ✅</div>';
  return `<table>
    <thead><tr><th>직원</th><th>일자</th><th>코드</th><th>내용</th><th>심각도</th><th>상태</th><th>조치</th></tr></thead>
    <tbody>${list.map(rowHtml).join('')}</tbody></table>`;
}

function rowHtml(a) {
  const next = NEXT[Math.min(NEXT.indexOf(a.status) + 1, NEXT.length - 1)];
  return `<tr>
    <td>${esc(a.emp_name || a.employee_id)}<br><span class="muted">${esc(a.employee_no || '')}</span></td>
    <td>${esc(a.work_date || '')}</td>
    <td><code>${esc(a.code)}</code></td>
    <td>${esc(a.message)}</td>
    <td><span class="badge ${a.severity}">${esc(a.severity)}</span></td>
    <td><span class="badge status">${STATUS_LABELS[a.status] || a.status}</span></td>
    <td>${a.status === 'done' ? '—' :
      `<button data-id="${a.id}" data-next="${next}" class="advance">${STATUS_LABELS[next]}(으)로</button>`}</td>
  </tr>`;
}

async function advance(id, toStatus) {
  const comment = prompt(`조치 코멘트 (→ ${STATUS_LABELS[toStatus]})`, '') || '';
  await api(`/api/anomalies/${id}/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toStatus, comment, actorId: 1 }),
  });
  load();
}

async function load() {
  const { data } = await api('/api/dashboard?actor=admin');
  document.getElementById('cards').innerHTML = `
    <div class="card crit"><div class="num">${data.summary.critical_open}</div><div class="label">긴급 미처리</div></div>
    <div class="card warn"><div class="num">${data.summary.warning_open}</div><div class="label">경고 미처리</div></div>
    <div class="card total"><div class="num">${data.summary.total_open}</div><div class="label">전체 미처리</div></div>`;
  document.getElementById('risks').innerHTML = rows(data.today_risks);
  document.getElementById('weekly').innerHTML = rows(data.weekly_52h_near);
  document.getElementById('breaks').innerHTML = rows(data.break_unconfirmed);
  document.getElementById('overtime').innerHTML = rows(data.unapproved_overtime);

  document.querySelectorAll('.advance').forEach((b) =>
    b.addEventListener('click', () => advance(b.dataset.id, b.dataset.next)));
}

document.getElementById('reanalyze').addEventListener('click', async () => {
  const s = document.getElementById('status');
  s.textContent = '분석 중...';
  const { data } = await api('/api/analyze', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-06-22', to: '2026-06-27', actor: 'admin' }),
  });
  s.textContent = `완료 · 이상 후보 ${data.anomalies ?? data.anomalies}건`;
  load();
});

load();
