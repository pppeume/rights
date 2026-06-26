const api = (p, o) => fetch(p, o).then((r) => r.json());
const qs = new URLSearchParams(location.search);
let coords = null;

// 기기 ID: 로컬에 보관(데모용)
function deviceId() {
  let id = localStorage.getItem('deviceId');
  if (!id) { id = 'dev-' + Math.random().toString(36).slice(2, 8); localStorage.setItem('deviceId', id); }
  return id;
}

// QR 딥링크로 들어온 경우 토큰/현장 자동 입력
if (qs.get('token')) document.getElementById('token').value = qs.get('token');
if (qs.get('site')) document.getElementById('site').value = qs.get('site');

async function loadEmployees() {
  const { data } = await api('/api/employees');
  document.getElementById('employee').innerHTML = data
    .filter((e) => e.role === 'employee')
    .map((e) => `<option value="${e.id}" data-device="${e.device_id || ''}">${e.name} (${e.employee_no})</option>`)
    .join('');
}

document.getElementById('useGps').addEventListener('click', () => {
  if (!navigator.geolocation) { coords = { latitude: 37.5663, longitude: 126.9779 }; setGps('시뮬레이션 좌표 사용'); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => { coords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude }; setGps(`${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)}`); },
    () => { coords = { latitude: 37.5663, longitude: 126.9779 }; setGps('권한 없음 → 본사 좌표 사용'); }
  );
});
function setGps(t) { document.getElementById('gps').textContent = t; }

async function punch(kind) {
  const emp = document.getElementById('employee');
  const body = {
    employeeId: Number(emp.value),
    siteId: Number(document.getElementById('site').value),
    token: document.getElementById('token').value.trim(),
    latitude: coords?.latitude ?? null,
    longitude: coords?.longitude ?? null,
    deviceId: deviceId(),
    wifiSsid: 'office-wifi',
  };
  const r = await api(`/api/${kind}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const el = document.getElementById('result');
  if (!r.ok) { el.innerHTML = `<div class="result" style="color:var(--crit)">❌ ${r.error}</div>`; return; }
  const d = r.data;
  el.innerHTML = `<div class="result">
    ✅ ${kind === 'checkin' ? '출근' : '퇴근'} 기록됨<br>
    거리: ${d.distance_m ?? '—'}m · 반경 내: ${d.within_radius === null ? '—' : d.within_radius ? '예' : '아니오 ⚠'}<br>
    기기 불일치: ${d.device_mismatch ? '예 ⚠' : '아니오'} · 후속 이상후보: ${d.anomalies_after}건
  </div>`;
}

document.getElementById('in').addEventListener('click', () => punch('checkin'));
document.getElementById('out').addEventListener('click', () => punch('checkout'));

document.getElementById('dispute').addEventListener('click', async () => {
  const r = await api('/api/disputes', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      employeeId: Number(document.getElementById('employee').value),
      disputeType: document.getElementById('dtype').value,
      message: document.getElementById('dmsg').value,
    }),
  });
  document.getElementById('result').innerHTML = r.ok
    ? '<div class="result">✅ 이의제기가 접수되었습니다.</div>'
    : `<div class="result" style="color:var(--crit)">❌ ${r.error}</div>`;
});

loadEmployees();
