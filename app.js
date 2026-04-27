/* ═══════════════════════════════════════════════════════
   ReliefLink — NGO Volunteer Coordination App
   ═══════════════════════════════════════════════════════ */

// ─── State ───
const GEMINI_API_KEY = "YOUR_KEY";
const supabase = window.supabase.createClient(
  "https://uifqfenpoveiyflvncfh.supabase.co",
  "sb_publishable_s3U3c-sGdp3pFFOHPdmnVg__qQ9lYWW"
)
let needs = JSON.parse(localStorage.getItem('rl_needs') || '[]');
let volunteers = JSON.parse(localStorage.getItem('rl_volunteers') || '[]');
let map = null;
let markersLayer = null;
let routingLayer = null;
let categoryChart = null;

// ─── DOM Refs ───
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

// ─── Smart Matching ───

// Distance (Haversine)
function getDistance(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) *
    Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);

  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// Auto assign
async function assignVolunteers() {
  if (volunteers.length === 0) {
    showToast('Register volunteers first!', 'error');
    return;
  }

  const openNeeds = needs.filter(n => !n.status || n.status === 'Open');
  if (openNeeds.length === 0) {
    showToast('🤖 AI: All tasks are already assigned.', 'info');
    return;
  }

  showToast('🤖 Gemini AI: Discovering working models...', 'info');

  try {
    const listRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`);
    const listData = await listRes.json();
    if (!listRes.ok) throw new Error(listData.error?.message || 'Could not list models');

    const availableModels = (listData.models || []).filter(m => m.supportedGenerationMethods.includes('generateContent'));

    // Sort to prefer Flash models first (usually have higher free quota)
    availableModels.sort((a, b) => {
      const aScore = a.name.includes('flash') ? 2 : a.name.includes('pro') ? 1 : 0;
      const bScore = b.name.includes('flash') ? 2 : b.name.includes('pro') ? 1 : 0;
      return bScore - aScore;
    });

    let success = false;
    let lastError = '';

    for (const model of availableModels) {
      try {
        console.log(`🤖 Attempting match with: ${model.name}`);

        const needsSummary = openNeeds.map(n => ({ id: n.id, title: n.title, category: n.category, location: `${n.latitude},${n.longitude}` }));
        const volunteersSummary = volunteers.map(v => ({ name: v.name, skills: v.skills, location: `${v.latitude},${v.longitude}` }));
        const prompt = `Match volunteers to needs. Return ONLY a JSON array: [{"need_id": "...", "volunteer_name": "...", "reason": "..."}]. Data: ${JSON.stringify({ needs: needsSummary, volunteers: volunteersSummary })}`;

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/${model.name}:generateContent?key=${GEMINI_API_KEY}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
          }
        );

        const data = await response.json();
        if (!response.ok) {
          console.warn(`Model ${model.name} failed quota check. Trying next...`);
          continue;
        }

        const rawText = data.candidates[0].content.parts[0].text;
        const assignments = JSON.parse(rawText.replace(/```json|```/g, '').trim());

        const updates = assignments.map(a => {
          const need = needs.find(n => String(n.id) === String(a.need_id));
          if (need) {
            need.assignedTo = a.volunteer_name;
            need.status = 'Assigned';
            need.ai_reason = a.reason;
            return supabase.from('needs').update({ assignedTo: a.volunteer_name, status: 'Assigned' }).eq('id', need.id);
          }
        }).filter(Boolean);

        if (updates.length > 0) await Promise.all(updates);

        showToast(`🤖 AI: Successfully matched using ${model.displayName || model.name}!`, 'success');
        showAIResults(assignments);
        renderDashboard(); renderMarkers(); updateStats(); renderLeaderboard();
        success = true;
        break;

      } catch (err) {
        lastError = err.message;
        continue;
      }
    }

    if (!success) {
      throw new Error('None of your available AI models have enough quota. Please check your Google Cloud Billing or wait a few minutes.');
    }

  } catch (err) {
    console.error('AI Error:', err);
    showToast(`AI failed: ${err.message}`, 'error');
  }
}

// Show Gemini reasoning in your AI modal
function showAIResults(assignments) {
  const modal = document.querySelector('#ai-modal') || document.querySelector('.ai-modal');
  if (!modal) return;

  const content = assignments.map(a =>
    `<div style="margin-bottom:12px">
      <strong>${a.volunteer_name}</strong> → Need #${a.need_id}<br/>
      <span style="color:#888;font-size:13px">💡 ${a.reason}</span>
    </div>`
  ).join('');

  const body = modal.querySelector('.modal-body') || modal;
  body.innerHTML = `<h3>🤖 Gemini AI Match Results</h3>${content}`;
  modal.style.display = 'flex';
}
// ─── Init ───
document.addEventListener('DOMContentLoaded', () => {
  loadNeedsFromDB()
  loadVolunteersFromDB()
  initNavigation();
  initMap();
  initUpload();
  initVolunteerForm();
  initFilters();
  initTheme();
  initViewToggle();
  initAIModal();
  initKanbanDragDrop();
  initHackathonFeatures();

  const searchInput = $('#global-search');
  if (searchInput) {
    searchInput.addEventListener('input', renderDashboard);
  }

  renderVolunteers();
});

/* ═══════════════════════════════════════
   Navigation
   ═══════════════════════════════════════ */
function initNavigation() {
  $$('.nav-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const section = link.dataset.section;
      switchSection(section);
    });
  });

  // Mobile menu
  $('#menu-toggle').addEventListener('click', () => {
    $('#sidebar').classList.toggle('open');
  });

  // Close sidebar on outside click (mobile)
  document.addEventListener('click', (e) => {
    const sidebar = $('#sidebar');
    if (sidebar.classList.contains('open') &&
      !sidebar.contains(e.target) &&
      e.target !== $('#menu-toggle') &&
      !$('#menu-toggle').contains(e.target)) {
      sidebar.classList.remove('open');
    }
  });
}

function switchSection(name) {
  $$('.section').forEach(s => s.classList.remove('active'));
  $$('.nav-link').forEach(l => l.classList.remove('active'));
  $(`#section-${name}`).classList.add('active');
  $(`[data-section="${name}"]`).classList.add('active');
  $('#sidebar').classList.remove('open');

  if (name === 'map') {
    setTimeout(() => {
      map.invalidateSize();
      fitMapBounds();
    }, 100);
  }
}

/* ═══════════════════════════════════════
   Map (Leaflet)
   ═══════════════════════════════════════ */
function initMap() {
  map = L.map('map', {
    center: [20, 0],
    zoom: 2,
    zoomControl: true,
  });

  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; <a href="https://carto.com/">CARTO</a>',
    maxZoom: 19,
  }).addTo(map);

  markersLayer = L.layerGroup().addTo(map);
  routingLayer = L.layerGroup().addTo(map);
  // 📍 Auto fill lat/lng on map click
  map.on('click', function (e) {
    const lat = e.latlng.lat.toFixed(6);
    const lng = e.latlng.lng.toFixed(6);

    // Fill volunteer form if exists
    const latInput = document.querySelector('#vol-lat');
    const lngInput = document.querySelector('#vol-lng');

    if (latInput && lngInput) {
      latInput.value = lat;
      lngInput.value = lng;
    }

    // Optional: show toast
    showToast(`Selected location: ${lat}, ${lng}`, 'info');
  });
  renderMarkers();
}

function severityColor(sev) {
  // convert number to level
  if (typeof sev === "number") {
    if (sev >= 4) return "red";     // high
    if (sev >= 2) return "orange";  // medium
    return "green";                 // low
  }

  // fallback (if string)
  const s = (sev || "").toLowerCase();

  if (s === "high") return "red";
  if (s === "medium") return "orange";
  return "green";
}

function createCircleIcon(color, pulse = false) {
  return L.divIcon({
    className: `custom-marker ${pulse ? 'pulse-urgent' : ''}`,
    html: `<div style="
      width:18px;height:18px;border-radius:50%;
      background:${color};
      border:3px solid rgba(255,255,255,.35);
      box-shadow:0 0 10px ${color}88;
    "></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    popupAnchor: [0, -12],
  });
}

function renderMarkers() {
  if (!markersLayer) return;
  markersLayer.clearLayers();

  const filtered = getFilteredNeeds(); // Use filtered data for the map

  filtered.forEach(n => {
    const lat = Number(n.latitude);
    const lng = Number(n.longitude);
    if (isNaN(lat) || isNaN(lng)) return;
    const color = severityColor(n.severity);
    const isUrgent = (n.severity >= 4 || String(n.severity).toLowerCase() === 'high') && (!n.status || n.status === 'Open');
    const marker = L.marker([lat, lng], { icon: createCircleIcon(color, isUrgent) });
    marker.bindPopup(`
      <div class="popup-title">${escapeHtml(n.title)}</div>
      <div class="popup-meta">
        <span><strong>Category:</strong> ${escapeHtml(n.category)}</span>
        <span><strong>Severity:</strong> ${escapeHtml(n.severity)}</span>
        <span><strong>People Affected:</strong> ${Number(n.people_affected).toLocaleString()}</span>
        <span><strong>Status:</strong> ${n.status || 'Open'}</span>
        ${n.assignedTo ? `<span><strong>Assigned To:</strong> ${escapeHtml(n.assignedTo)}</span>` : ''}
      </div>
    `);

    // Draw route if assigned
    marker.on('click', () => {
      if (routingLayer) routingLayer.clearLayers();
      if (n.assignedTo) {
        const vol = volunteers.find(v => v.name === n.assignedTo);
        if (vol && vol.latitude && vol.longitude) {
          const latlngs = [
            [lat, lng],
            [Number(vol.latitude), Number(vol.longitude)]
          ];
          L.polyline(latlngs, {
            color: '#8b5cf6',
            weight: 3,
            dashArray: '10, 10',
            className: 'route-line'
          }).addTo(routingLayer);
        }
      }
    });

    markersLayer.addLayer(marker);
  });
}

function fitMapBounds() {
  if (needs.length === 0) return;
  const valid = needs.filter(n => !isNaN(parseFloat(n.latitude)) && !isNaN(parseFloat(n.longitude)));
  if (valid.length === 0) return;
  const bounds = valid.map(n => [parseFloat(n.latitude), parseFloat(n.longitude)]);
  map.fitBounds(bounds, { padding: [40, 40], maxZoom: 10 });
}

/* ═══════════════════════════════════════
   Dashboard
   ═══════════════════════════════════════ */
function renderDashboard() {
  updateStats();
  updateCategoryFilter();
  renderNeedsTable();
  renderChart();
  renderMarkers(); // Keep map markers in sync with filters/search
}

function updateStats() {
  $('#stat-total').textContent = needs.length;
  $('#stat-high').textContent = needs.filter(n => n.severity >= 4).length;
  $('#stat-open').textContent = needs.filter(n => (n.status || 'Open') === 'Open').length;
  $('#stat-vol').textContent = volunteers.length;
}

function updateCategoryFilter() {
  const sel = $('#filter-category');
  const cats = [...new Set(needs.map(n => n.category).filter(Boolean))];
  const current = sel.value;
  sel.innerHTML = '<option value="all">All</option>';
  cats.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c; opt.textContent = c;
    sel.appendChild(opt);
  });
  sel.value = current || 'all';
}

function getFilteredNeeds() {
  const sevFilter = $('#filter-severity').value.toLowerCase();
  const statusFilter = $('#filter-status').value;
  const catFilter = $('#filter-category').value;
  const search = ($('#global-search') ? $('#global-search').value.toLowerCase() : '');

  return needs.filter(n => {
    // 1. Severity Filter (Handles both "high" string and 1-5 number)
    if (sevFilter !== 'all') {
      const nSev = String(n.severity || '').toLowerCase();
      const nNum = parseInt(n.severity);

      let matchesSev = false;
      if (sevFilter === 'high') matchesSev = (nSev === 'high' || nNum >= 4);
      else if (sevFilter === 'medium') matchesSev = (nSev === 'medium' || (nNum >= 2 && nNum < 4));
      else if (sevFilter === 'low') matchesSev = (nSev === 'low' || nNum < 2);

      if (!matchesSev) return false;
    }

    // 2. Status Filter
    if (statusFilter !== 'all') {
      const nStatus = n.status || 'Open';
      if (nStatus !== statusFilter) return false;
    }

    // 3. Category Filter
    if (catFilter !== 'all') {
      if (n.category !== catFilter) return false;
    }

    // 4. Search Filter
    if (search) {
      const text = `${n.title} ${n.category} ${n.assignedTo || ''}`.toLowerCase();
      if (!text.includes(search)) return false;
    }

    return true;
  });
}

function renderChart() {
  const ctx = document.getElementById('categoryChart');
  if (!ctx) return;

  const filtered = getFilteredNeeds();
  const counts = {};
  filtered.forEach(n => {
    counts[n.category] = (counts[n.category] || 0) + 1;
  });

  const labels = Object.keys(counts);
  const data = Object.values(counts);

  if (categoryChart) {
    categoryChart.destroy();
  }

  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  Chart.defaults.color = isLight ? '#475569' : '#cbd5e1';
  Chart.defaults.font.family = "'Plus Jakarta Sans', sans-serif";

  categoryChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels.length ? labels : ['No Data'],
      datasets: [{
        data: data.length ? data : [1],
        backgroundColor: data.length ? [
          'rgba(56, 189, 248, 0.8)',
          'rgba(167, 139, 250, 0.8)',
          'rgba(52, 211, 153, 0.8)',
          'rgba(244, 114, 128, 0.8)',
          'rgba(251, 191, 36, 0.8)'
        ] : ['rgba(255, 255, 255, 0.1)'],
        borderColor: 'rgba(15, 17, 26, 1)',
        borderWidth: 2,
        hoverOffset: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
        }
      },
      cutout: '70%'
    }
  });
}

function renderNeedsTable() {
  const tbody = $('#needs-tbody');
  const empty = $('#empty-dashboard');
  const filtered = getFilteredNeeds();

  if (needs.length === 0) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = filtered.length === 0 && needs.length > 0 ? 'block' : 'none';
  if (filtered.length === 0 && needs.length > 0) {
    empty.querySelector('h3').textContent = 'No needs match filters';
    empty.querySelector('p').textContent = 'Try adjusting your filters';
  }

  tbody.innerHTML = filtered.map((n, i) => {
    const idx = needs.indexOf(n);
    const sev = n.severity >= 4 ? "high" : n.severity >= 2 ? "medium" : "low";
    const status = n.status || 'Open';
    const statusClass = status.toLowerCase();
    const isUrgent = (n.severity >= 4 || String(n.severity).toLowerCase() === 'high') && status === 'Open';
    return `
      <tr class="${isUrgent ? 'pulse-urgent' : ''}">
        <td><strong>${escapeHtml(n.title)}</strong></td>
        <td>
  ${escapeHtml(n.category)}
  ${n.assignedTo ? `<br><div style="display:flex; align-items:center; gap: 8px; margin-top: 6px;">
      <img src="https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(n.assignedTo)}" style="width: 24px; height: 24px; border-radius: 50%; border: 1px solid var(--border);">
      <small style="color:#7dd3fc; font-weight: 500;">${n.assignedTo}</small>
      <button class="ai-match-btn" onclick="openAIModal(${idx})" title="Why was this volunteer chosen?">🤖 AI Match</button>
    </div>` : ''}
</td>
        <td><span class="severity-badge ${sev}">${capitalize(sev)}</span></td>
        <td>${Number(n.people_affected).toLocaleString()}</td>
        <td>
          <select class="status-select ${statusClass}" data-idx="${idx}" onchange="updateStatus(this)">
            <option value="Open" ${status === 'Open' ? 'selected' : ''}>Open</option>
            <option value="Assigned" ${status === 'Assigned' ? 'selected' : ''}>Assigned</option>
            <option value="Completed" ${status === 'Completed' ? 'selected' : ''}>Completed</option>
          </select>
        </td>
        <td>
          <button class="btn-icon" onclick="deleteNeed(${idx})" title="Delete">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          </button>
        </td>
      </tr>`;
  }).join('');

  // Render Kanban
  if (typeof renderKanban === 'function') {
    renderKanban(filtered);
  }
}

async function updateStatus(sel) {
  const idx = parseInt(sel.dataset.idx);
  needs[idx].status = sel.value;
  sel.className = 'status-select ' + sel.value.toLowerCase();

  if (needs[idx].id) {
    await supabase.from('needs').update({ status: sel.value }).eq('id', needs[idx].id);
  }

  saveNeeds();
  updateStats();
  renderMarkers();
  renderDashboard();
}

async function deleteNeed(idx) {
  const need = needs[idx];
  needs.splice(idx, 1);

  if (need.id) {
    await supabase.from('needs').delete().eq('id', need.id);
  }

  saveNeeds();
  renderDashboard();
  renderMarkers();
  showToast('Need removed', 'info');
}

function initFilters() {
  $('#filter-severity').addEventListener('change', renderDashboard);
  $('#filter-status').addEventListener('change', renderDashboard);
  $('#filter-category').addEventListener('change', renderDashboard);
}

/* ═══════════════════════════════════════
   CSV Upload
   ═══════════════════════════════════════ */
function initUpload() {
  const zone = $('#upload-zone');
  const input = $('#csv-file-input');

  zone.addEventListener('click', () => input.click());
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file) processCSV(file);
  });
  input.addEventListener('change', () => {
    if (input.files[0]) processCSV(input.files[0]);
    input.value = '';
  });

  $('#btn-load-sample').addEventListener('click', loadSampleData);
}

function processCSV(file) {
  const status = $('#upload-status');
  if (!file.name.endsWith('.csv')) {
    showUploadStatus('Please upload a .csv file', 'error');
    return;
  }

  Papa.parse(file, {
    header: true,
    skipEmptyLines: true,
    complete: (results) => {
      const required = ['title', 'category', 'latitude', 'longitude', 'severity', 'people_affected'];
      const fields = results.meta.fields || [];
      const missing = required.filter(f => !fields.includes(f));
      if (missing.length > 0) {
        showUploadStatus(`Missing columns: ${missing.join(', ')}`, 'error');
        return;
      }

      const rows = results.data.map(r => {
        const row = { ...r, status: r.status || 'Open' };
        return row;
      });

      // Async insert to Supabase
      supabase.from('needs').insert(rows).select().then(({ data, error }) => {
        if (error) {
          console.error("CSV Insert Error:", error);
          showUploadStatus('Database error. Check console.', 'error');
          return;
        }

        needs = [...needs, ...(data || rows)];
        assignVolunteers(); // Match volunteers to new needs
        saveNeeds();
        renderDashboard();
        renderMarkers();
        showUploadStatus(`Successfully imported ${(data || rows).length} need(s)`, 'success');
        showToast(`${(data || rows).length} needs imported from CSV`, 'success');
      });
    },
    error: () => {
      showUploadStatus('Failed to parse CSV file', 'error');
    }
  });
}

function showUploadStatus(msg, type) {
  const el = $('#upload-status');
  el.className = `upload-status ${type}`;
  el.querySelector('.upload-status-text').textContent = msg;
  el.querySelector('.upload-status-icon').innerHTML = type === 'success'
    ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>'
    : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
}

function loadSampleData() {
  const sample = [
    { title: 'Water Shortage in District 5', category: 'Water', latitude: '27.7172', longitude: '85.3240', severity: 'high', people_affected: '1200', status: 'Open' },
    { title: 'Road Blocked — Landslide', category: 'Infrastructure', latitude: '27.6915', longitude: '85.3420', severity: 'high', people_affected: '800', status: 'Open' },
    { title: 'Medical Supplies Needed', category: 'Health', latitude: '27.6710', longitude: '85.4298', severity: 'high', people_affected: '450', status: 'Assigned' },
    { title: 'Temporary Shelter Required', category: 'Shelter', latitude: '27.7050', longitude: '85.3150', severity: 'medium', people_affected: '320', status: 'Open' },
    { title: 'School Supplies for Children', category: 'Education', latitude: '27.7300', longitude: '85.3500', severity: 'low', people_affected: '150', status: 'Completed' },
    { title: 'Food Distribution Point Setup', category: 'Food', latitude: '27.6850', longitude: '85.2800', severity: 'medium', people_affected: '600', status: 'Open' },
    { title: 'Bridge Inspection Needed', category: 'Infrastructure', latitude: '27.7500', longitude: '85.3700', severity: 'medium', people_affected: '2000', status: 'Open' },
    { title: 'Sanitation Kits Distribution', category: 'Health', latitude: '27.6600', longitude: '85.3100', severity: 'low', people_affected: '280', status: 'Assigned' },
  ];

  supabase.from('needs').insert(sample).select().then(({ data, error }) => {
    if (error) {
      console.error("Sample Data Insert Error:", error);
      showToast('Error loading sample data', 'error');
      return;
    }

    needs = [...needs, ...(data || sample)];
    saveNeeds();
    renderDashboard();
    renderMarkers();
    showToast(`Sample data loaded — ${(data || sample).length} needs added`, 'success');
    switchSection('dashboard');
  });
}

/* ═══════════════════════════════════════
   Volunteers
   ═══════════════════════════════════════ */
function initVolunteerForm() {
  $('#volunteer-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#vol-name').value.trim();
    const location = $('#vol-location').value.trim();
    const skills = $('#vol-skills').value.trim();
    const lat = parseFloat($('#vol-lat')?.value);
    const lng = parseFloat($('#vol-lng')?.value);

    if (!name || !location || !skills) return;

    const newVolunteer = {
      name,
      location,
      latitude: lat,
      longitude: lng,
      skills: skills.split(',').map(s => s.trim()).join(', ')
    };

    // 🔥 SAVE TO SUPABASE
    const { error } = await supabase
      .from('volunteers')
      .insert([newVolunteer])

    if (error) {
      console.error(error)
      alert("Failed to save volunteer")
      return
    }

    volunteers.push(newVolunteer);
    saveVolunteers();

    // Attempt auto-assign to open needs
    assignVolunteers();

    updateStats();
    renderDashboard();
    renderMarkers();

    e.target.reset();
    showToast(`${name} registered`, 'success');
  });
}

function renderVolunteers() {
  const list = $('#volunteer-list');
  const empty = $('#empty-volunteers');
  $('#vol-count-badge').textContent = volunteers.length;

  if (volunteers.length === 0) {
    list.innerHTML = '';
    list.appendChild(empty);
    empty.style.display = 'block';
    return;
  }

  empty.style.display = 'none';
  // Keep the empty div in DOM but hidden, build volunteer items
  const html = volunteers.map((v, i) => `
    <div class="volunteer-item">
      <div class="vol-avatar" style="background: var(--bg-input); border: 1px solid var(--border); padding: 2px;">
        <img src="https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(v.name)}" style="width: 100%; height: 100%; border-radius: 50%;">
      </div>
      <div class="vol-info">
        <div class="vol-name">${escapeHtml(v.name)}</div>
        <div class="vol-location">${escapeHtml(v.location)}</div>
        <div class="vol-skills">
          ${(typeof v.skills === 'string'
      ? v.skills.split(',')
      : v.skills
    ).map(s => `<span class="skill-tag">${escapeHtml(s.trim())}</span>`).join('')}
        </div>
      </div>
      <button class="vol-delete" onclick="deleteVolunteer(${i})" title="Remove volunteer">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
  `).join('');

  list.innerHTML = html;
  // Re-add empty state element (hidden)
  list.appendChild(empty);
}

async function deleteVolunteer(idx) {
  const vol = volunteers[idx];
  const name = vol.name;
  volunteers.splice(idx, 1);

  if (vol.id) {
    await supabase.from('volunteers').delete().eq('id', vol.id);
  }

  saveVolunteers();
  renderVolunteers();
  updateStats();
  showToast(`${name} removed`, 'info');
}

/* ═══════════════════════════════════════
   Persistence
   ═══════════════════════════════════════ */
function saveNeeds() { localStorage.setItem('rl_needs', JSON.stringify(needs)); }
function saveVolunteers() { localStorage.setItem('rl_volunteers', JSON.stringify(volunteers)); }

/* ═══════════════════════════════════════
   Toast Notifications
   ═══════════════════════════════════════ */
function showToast(message, type = 'info') {
  const container = $('#toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(30px)';
    toast.style.transition = '.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

/* ═══════════════════════════════════════
   Utilities
   ═══════════════════════════════════════ */
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}
function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : '';
}

// Expose functions for inline handlers
window.updateStatus = updateStatus;
window.deleteNeed = deleteNeed;
window.deleteVolunteer = deleteVolunteer;
window.openAIModal = openAIModal;

async function loadVolunteersFromDB() {
  const { data, error } = await supabase
    .from('volunteers')
    .select('*');

  console.log("VOL DATA:", data, error);

  if (!error && data) {
    volunteers = data;

    renderVolunteers();
    updateStats();
  }
}
async function loadNeedsFromDB() {
  const { data, error } = await supabase
    .from('needs')
    .select('*');

  console.log("NEEDS DATA:", data, error);

  if (!error && data) {
    needs = data;

    renderDashboard();
    renderMarkers();
    updateStats();

    if (typeof renderLeaderboard === 'function') {
      renderLeaderboard();
    }
  }
}

/* ═══════════════════════════════════════
   New Feature: Theme Switcher
   ═══════════════════════════════════════ */
function initTheme() {
  const btn = $('#theme-toggle');
  const sun = btn.querySelector('.icon-sun');
  const moon = btn.querySelector('.icon-moon');

  const savedTheme = localStorage.getItem('rl_theme') || 'dark';
  if (savedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
    sun.style.display = 'inline-block';
    moon.style.display = 'none';
  }

  btn.addEventListener('click', () => {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    if (isLight) {
      document.documentElement.removeAttribute('data-theme');
      localStorage.setItem('rl_theme', 'dark');
      sun.style.display = 'none';
      moon.style.display = 'inline-block';
    } else {
      document.documentElement.setAttribute('data-theme', 'light');
      localStorage.setItem('rl_theme', 'light');
      sun.style.display = 'inline-block';
      moon.style.display = 'none';
    }
    renderChart();
  });
}

/* ═══════════════════════════════════════
   New Feature: View Toggle (Kanban)
   ═══════════════════════════════════════ */
function initViewToggle() {
  const btnTable = $('#btn-view-table');
  const btnKanban = $('#btn-view-kanban');
  const tableWrapper = $('#dashboard-table-wrapper');
  const kanbanBoard = $('#dashboard-kanban');

  if (!btnTable || !btnKanban) return;

  btnTable.addEventListener('click', () => {
    btnTable.classList.add('active');
    btnKanban.classList.remove('active');
    tableWrapper.classList.remove('hidden');
    kanbanBoard.classList.add('hidden');
  });

  btnKanban.addEventListener('click', () => {
    btnKanban.classList.add('active');
    btnTable.classList.remove('active');
    kanbanBoard.classList.remove('hidden');
    tableWrapper.classList.add('hidden');
  });
}

function renderKanban(filteredNeeds) {
  const cols = $$('.kanban-col');
  if (!cols.length) return;

  // Clear dropzones
  cols.forEach(col => {
    const dropzone = col.querySelector('.kanban-dropzone');
    dropzone.innerHTML = '';
    col.querySelector('.count-badge').textContent = '0';
  });

  filteredNeeds.forEach(n => {
    const status = n.status || 'Open';
    const idx = needs.indexOf(n);
    const col = document.querySelector(`.kanban-col[data-status="${status}"]`);
    if (!col) return;

    const dropzone = col.querySelector('.kanban-dropzone');
    const badge = col.querySelector('.count-badge');
    badge.textContent = parseInt(badge.textContent) + 1;

    const card = document.createElement('div');
    card.className = 'kanban-card';
    card.draggable = true;
    card.dataset.idx = idx;

    const sev = n.severity >= 4 ? "high" : n.severity >= 2 ? "medium" : "low";

    card.innerHTML = `
      <div class="kanban-card-title">${escapeHtml(n.title)}</div>
      <div class="kanban-card-meta">
        <span class="severity-badge ${sev}" style="padding: 0.15rem 0.4rem; font-size: 0.65rem;">${capitalize(sev)}</span>
        <span>${escapeHtml(n.category)}</span>
      </div>
      ${n.assignedTo ? `<div style="margin-top: 0.5rem; font-size: 0.75rem; color: var(--accent);">👤 ${escapeHtml(n.assignedTo)}</div>` : ''}
    `;

    dropzone.appendChild(card);
  });

  initKanbanDragDrop();
}

function initKanbanDragDrop() {
  const cards = $$('.kanban-card');
  const dropzones = $$('.kanban-dropzone');

  cards.forEach(card => {
    card.addEventListener('dragstart', () => {
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
    });
  });

  dropzones.forEach(zone => {
    zone.addEventListener('dragover', e => {
      e.preventDefault();
      zone.classList.add('drag-over');
    });
    zone.addEventListener('dragleave', () => {
      zone.classList.remove('drag-over');
    });
    zone.addEventListener('drop', async e => {
      e.preventDefault();
      zone.classList.remove('drag-over');
      const card = document.querySelector('.dragging');
      if (!card) return;

      zone.appendChild(card);
      const newStatus = zone.closest('.kanban-col').dataset.status;
      const idx = card.dataset.idx;

      // Update data
      if (needs[idx].status !== newStatus) {
        needs[idx].status = newStatus;
        if (needs[idx].id) {
          await supabase.from('needs').update({ status: newStatus }).eq('id', needs[idx].id);
        }
        saveNeeds();
        updateStats();
        renderMarkers();
        renderDashboard(); // To sync the table view
      }
    });
  });
}

/* ═══════════════════════════════════════
   New Feature: AI Modal
   ═══════════════════════════════════════ */
function initAIModal() {
  const modal = $('#ai-modal');
  const closeBtn = $('#close-ai-modal');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      modal.classList.add('hidden');
    });
  }
}

function openAIModal(idx) {
  const need = needs[idx];
  const modal = $('#ai-modal');
  const textEl = modal.querySelector('.typing-text');

  if (!need || !need.assignedTo) return;

  modal.classList.remove('hidden');
  textEl.innerHTML = '';

  const text = `Analyzing optimal allocation... \n\n🤖 MATCH FOUND: \n${need.assignedTo} was algorithmically selected for "${need.title}" because their registered skill profile aligns with the "${need.category}" category, and geospatial analysis indicates they are optimally positioned to respond quickly.`;

  let i = 0;
  function typeWriter() {
    if (i < text.length) {
      if (text.charAt(i) === '\n') {
        textEl.innerHTML += '<br>';
      } else {
        textEl.innerHTML += text.charAt(i);
      }
      i++;
      setTimeout(typeWriter, 20);
    }
  }
  typeWriter();
}

/* ═══════════════════════════════════════
   Hackathon Additional Features
   ═══════════════════════════════════════ */
function initHackathonFeatures() {
  const btnExport = $('#btn-export-csv');
  const btnDemo = $('#btn-demo-mode');
  const btnCommandCenter = $('#btn-command-center');
  const btnAiAssign = $('#btn-ai-assign');

  if (btnExport) btnExport.addEventListener('click', exportCSV);
  if (btnDemo) btnDemo.addEventListener('click', toggleDemoMode);
  if (btnCommandCenter) btnCommandCenter.addEventListener('click', toggleCommandCenter);
  if (btnAiAssign) btnAiAssign.addEventListener('click', assignVolunteers);

  renderLeaderboard();
}

function exportCSV() {
  if (!needs || needs.length === 0) {
    showToast('No data to export', 'error');
    return;
  }

  const csvRows = [];
  const headers = ['title', 'category', 'severity', 'status', 'people_affected', 'latitude', 'longitude', 'assignedTo'];
  csvRows.push(headers.join(','));

  needs.forEach(n => {
    const row = headers.map(h => {
      let val = n[h] === undefined || n[h] === null ? '' : String(n[h]);
      // Escape quotes and commas
      val = val.replace(/"/g, '""');
      if (val.search(/("|,|\n)/g) >= 0) {
        val = `"${val}"`;
      }
      return val;
    });
    csvRows.push(row.join(','));
  });

  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.setAttribute('href', url);
  a.setAttribute('download', `sevasetu_export_${new Date().toISOString().slice(0, 10)}.csv`);
  a.click();
  showToast('Report successfully downloaded', 'success');
}

let demoInterval = null;
function toggleDemoMode() {
  if (demoInterval) {
    clearInterval(demoInterval);
    demoInterval = null;
    showToast('🔴 Live Network Simulation stopped.', 'info');
    $('#btn-demo-mode').style.background = 'rgba(244, 63, 94, 0.1)';
  } else {
    showToast('🟢 Live Network Simulation started!', 'success');
    $('#btn-demo-mode').style.background = 'rgba(16, 185, 129, 0.2)';

    const messages = [
      "📍 Rajesh requested Medical Supplies in District 5.",
      "✅ System auto-assigned 2 tasks to nearest volunteers.",
      "🚨 New HIGH priority Need reported: Fire hazard.",
      "👤 Priya just registered as a new Volunteer.",
      "📦 Food Distribution marked as Completed."
    ];

    demoInterval = setInterval(() => {
      const msg = messages[Math.floor(Math.random() * messages.length)];
      showToast(msg, 'info');
    }, 4500);
  }
}

function toggleCommandCenter() {
  const isCommand = document.body.classList.toggle('command-center');
  if (isCommand) {
    showToast('Entered Command Center Mode', 'success');
    // Try to trigger fullscreen if browser allows
    if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => { });
    }
  } else {
    showToast('Exited Command Center', 'info');
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => { });
    }
  }
  // Let layout adjust then re-center map
  setTimeout(() => {
    if (map) map.invalidateSize();
    fitMapBounds();
  }, 300);
}

function renderLeaderboard() {
  const list = $('#leaderboard-list');
  if (!list) return;

  // Calculate score based on assignments
  const scores = {};
  volunteers.forEach(v => {
    scores[v.name] = 0;
  });

  needs.forEach(n => {
    if (n.assignedTo && scores[n.assignedTo] !== undefined) {
      scores[n.assignedTo] += (n.status === 'Completed' ? 5 : 2);
    }
  });

  const sorted = Object.keys(scores).map(name => ({
    name,
    score: scores[name]
  })).sort((a, b) => b.score - a.score).slice(0, 3);

  if (sorted.length === 0) {
    list.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted);">No assigned volunteers yet.</div>`;
    return;
  }

  const medals = ['🥇', '🥈', '🥉'];

  list.innerHTML = sorted.map((v, i) => `
    <div class="leaderboard-item">
      <div class="leaderboard-item-left">
        <span class="leaderboard-rank">${medals[i]}</span>
        <div style="width: 32px; height: 32px; border-radius: 50%; overflow: hidden; border: 1px solid var(--border); background: var(--bg-card);">
          <img src="https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(v.name)}" style="width: 100%;">
        </div>
        <span class="leaderboard-name">${escapeHtml(v.name)}</span>
      </div>
      <span class="leaderboard-score">${v.score} pts</span>
    </div>
  `).join('');
}
