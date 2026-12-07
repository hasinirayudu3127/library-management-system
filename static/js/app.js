(() => {
  "use strict";

  const VIEW_META = {
    dashboard: {
      title: "Dashboard",
      subtitle: "Library overview, circulation metrics, and recent activities",
    },
    books: {
      title: "Book Management",
      subtitle: "Manage library inventory, categories, publishers, and copy quantities",
    },
    students: {
      title: "Student Management",
      subtitle: "Register students, maintain academic details, and track active loans",
    },
    issue: {
      title: "Issue Books",
      subtitle: "Check out available books to registered students with automated due tracking",
    },
    return: {
      title: "Return Books",
      subtitle: "Process book returns, restore stock availability, and calculate overdue fines",
    },
    history: {
      title: "Issue History",
      subtitle: "Complete audit log of issued, overdue, and returned library transactions",
    },
  };

  const CHART_PALETTE = [
    "#0b1f3a",
    "#2563eb",
    "#0ea5e9",
    "#38bdf8",
    "#6366f1",
    "#1d4ed8",
    "#0284c7",
    "#60a5fa",
  ];

  const state = {
    activeView: "dashboard",
    today: new Date().toISOString().slice(0, 10),
    fineRate: 5,
    books: [],
    categories: [],
    students: [],
    departments: [],
    allTransactions: [],
    returnFilter: "issued",
    historyStatus: "all",
    pendingReturnTx: null,
    pendingDeleteAction: null,
  };

  // -------------------- UTILITIES --------------------
  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async function apiFetch(url, options = {}) {
    const config = {
      headers: { "Content-Type": "application/json" },
      ...options,
    };
    const res = await fetch(url, config);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function showToast(message, type = "success") {
    const container = document.getElementById("toastContainer");
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `<div class="toast-msg">${escapeHtml(message)}</div>`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateX(18px)";
      toast.style.transition = "all 0.2s ease";
      setTimeout(() => toast.remove(), 220);
    }, 3800);
  }

  function formatDateDisplay(isoDate) {
    if (!isoDate) return "—";
    const [y, m, d] = isoDate.split("-").map(Number);
    if (!y || !m || !d) return isoDate;
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }

  function addDaysIso(isoDate, days) {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + days);
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const dd = String(dt.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function diffDays(laterIso, earlierIso) {
    const [y1, m1, d1] = laterIso.split("-").map(Number);
    const [y2, m2, d2] = earlierIso.split("-").map(Number);
    const t1 = Date.UTC(y1, m1 - 1, d1);
    const t2 = Date.UTC(y2, m2 - 1, d2);
    return Math.round((t1 - t2) / (1000 * 60 * 60 * 24));
  }

  function getInitials(name) {
    return String(name || "")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || "")
      .join("") || "?";
  }

  function statusBadgeHtml(tx) {
    if (tx.display_status === "Overdue") {
      return `<span class="badge badge-danger">Overdue (${tx.overdue_days}d)</span>`;
    }
    if (tx.display_status === "Issued") {
      return `<span class="badge badge-blue">Issued</span>`;
    }
    if (tx.fine_amount > 0) {
      return `<span class="badge badge-warning">Returned Late</span>`;
    }
    return `<span class="badge badge-success">Returned</span>`;
  }

  // -------------------- NAVIGATION & MODALS --------------------
  function switchView(viewName) {
    if (!VIEW_META[viewName]) return;
    state.activeView = viewName;

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    document.querySelectorAll(".view-section").forEach((sec) => {
      sec.classList.toggle("active", sec.id === `view-${viewName}`);
    });

    document.getElementById("pageTitle").textContent = VIEW_META[viewName].title;
    document.getElementById("pageSubtitle").textContent = VIEW_META[viewName].subtitle;

    closeMobileSidebar();

    if (viewName === "dashboard") loadDashboard();
    if (viewName === "books") loadBooks();
    if (viewName === "students") loadStudents();
    if (viewName === "issue") loadIssueWorkspace();
    if (viewName === "return") loadReturns();
    if (viewName === "history") loadHistory();
  }

  function openMobileSidebar() {
    document.getElementById("sidebar").classList.add("open");
    document.getElementById("sidebarOverlay").classList.add("open");
  }

  function closeMobileSidebar() {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebarOverlay").classList.remove("open");
  }

  function openModal(id) {
    document.getElementById(id).classList.remove("hidden");
  }

  function closeModal(id) {
    document.getElementById(id).classList.add("hidden");
  }

  function updateFineRateUI(rate) {
    state.fineRate = rate;
    document.getElementById("sidebarFineRate").textContent = `₹${rate}`;
    document.getElementById("issuePolicyRate").textContent = `₹${rate}`;
    document.getElementById("returnFineRateLabel").textContent = `₹${rate} / overdue day`;
    document.getElementById("finePerDayInput").value = rate;
  }

  // -------------------- DASHBOARD MODULE --------------------
  async function loadDashboard() {
    try {
      const data = await apiFetch("/api/dashboard");
      state.today = data.today;
      updateFineRateUI(data.fine_rate);

      document.getElementById("topbarDate").textContent = formatDateDisplay(data.today);

      const s = data.summary;
      document.getElementById("statTotalBooks").textContent = s.total_books;
      document.getElementById("statTotalTitles").textContent = `${s.total_titles} unique title${s.total_titles === 1 ? "" : "s"}`;
      document.getElementById("statAvailableBooks").textContent = s.available_books;
      document.getElementById("statIssuedBooks").textContent = s.issued_books;
      document.getElementById("statStudents").textContent = s.registered_students;
      document.getElementById("statOverdueBooks").textContent = s.overdue_books;
      document.getElementById("statPendingFines").textContent = `₹${s.pending_fines} accrued fine${s.pending_fines === 1 ? "" : "s"}`;
      document.getElementById("finesCollectedPill").textContent = `Fines Collected: ₹${s.total_fines_collected}`;

      const badge = document.getElementById("sidebarOverdueBadge");
      if (s.overdue_books > 0) {
        badge.textContent = s.overdue_books;
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }

      renderWeeklyChart(data.charts.weekly_activity);
      renderCategoryChart(data.charts.category_distribution, s.total_books);
      renderRecentActivities(data.recent_activities);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function renderWeeklyChart(weeklyData) {
    const container = document.getElementById("weeklyChartContainer");
    if (!weeklyData || weeklyData.length === 0) {
      container.innerHTML = `<p class="muted">No circulation data yet.</p>`;
      return;
    }

    const width = 560;
    const height = 230;
    const pad = { top: 20, right: 16, bottom: 38, left: 36 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const maxVal = Math.max(
      4,
      ...weeklyData.flatMap((d) => [d.issued, d.returned])
    );
    const stepCount = 4;
    const yMax = Math.ceil(maxVal / stepCount) * stepCount;

    let gridSvg = "";
    for (let i = 0; i <= stepCount; i++) {
      const val = (yMax / stepCount) * i;
      const y = pad.top + plotH - (val / yMax) * plotH;
      gridSvg += `
        <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#e2eaf4" stroke-dasharray="${i === 0 ? "0" : "4 4"}" />
        <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748b">${val}</text>
      `;
    }

    const groupW = plotW / weeklyData.length;
    const barW = Math.min(22, groupW * 0.28);
    const gap = 5;

    let barsSvg = "";
    weeklyData.forEach((d, idx) => {
      const centerX = pad.left + idx * groupW + groupW / 2;
      const issuedH = (d.issued / yMax) * plotH;
      const returnedH = (d.returned / yMax) * plotH;

      const x1 = centerX - barW - gap / 2;
      const y1 = pad.top + plotH - issuedH;
      const x2 = centerX + gap / 2;
      const y2 = pad.top + plotH - returnedH;

      const tip = `${d.range}<br>Issued: <strong>${d.issued}</strong> &bull; Returned: <strong>${d.returned}</strong>`;

      barsSvg += `
        <g class="chart-group" data-tip="${escapeHtml(tip)}">
          <rect class="chart-bar" x="${x1}" y="${y1}" width="${barW}" height="${Math.max(issuedH, 2)}" rx="4" fill="#102a4c" />
          <rect class="chart-bar" x="${x2}" y="${y2}" width="${barW}" height="${Math.max(returnedH, 2)}" rx="4" fill="#38bdf8" />
          <text x="${centerX}" y="${height - 14}" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">${escapeHtml(d.label)}</text>
        </g>
      `;
    });

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Weekly issue and return bar chart">
        ${gridSvg}
        ${barsSvg}
      </svg>
    `;

    attachChartTooltips(container);
  }

  function renderCategoryChart(categories, totalBooks) {
    const container = document.getElementById("categoryChartContainer");
    if (!categories || categories.length === 0 || totalBooks === 0) {
      container.innerHTML = `<p class="muted">Add books to view category distribution.</p>`;
      return;
    }

    const size = 160;
    const cx = size / 2;
    const cy = size / 2;
    const radius = 56;
    const circumference = 2 * Math.PI * radius;

    let offset = 0;
    let segments = "";
    categories.forEach((cat, idx) => {
      const color = CHART_PALETTE[idx % CHART_PALETTE.length];
      const fraction = cat.total_copies / totalBooks;
      const dash = fraction * circumference;
      const tip = `${cat.category}: <strong>${cat.total_copies}</strong> copies (${cat.available_copies} available)`;
      segments += `
        <circle
          cx="${cx}"
          cy="${cy}"
          r="${radius}"
          fill="none"
          stroke="${color}"
          stroke-width="22"
          stroke-dasharray="${dash} ${circumference - dash}"
          stroke-dashoffset="${-offset}"
          transform="rotate(-90 ${cx} ${cy})"
          class="chart-bar"
          data-tip="${escapeHtml(tip)}"
        />
      `;
      offset += dash;
    });

    const topCats = categories.slice(0, 5);
    const barsHtml = topCats
      .map((cat, idx) => {
        const color = CHART_PALETTE[idx % CHART_PALETTE.length];
        const pct = Math.round((cat.total_copies / totalBooks) * 100);
        return `
          <div class="cat-row">
            <div class="cat-row-top">
              <span class="cat-name">
                <span class="cat-swatch" style="background:${color}"></span>
                ${escapeHtml(cat.category)}
              </span>
              <span class="cat-count">${cat.available_copies}/${cat.total_copies} avail</span>
            </div>
            <div class="cat-track">
              <div class="cat-fill" style="width:${pct}%; background:${color}"></div>
            </div>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `
      <div class="donut-box">
        <svg viewBox="0 0 ${size} ${size}" width="160" height="160" role="img" aria-label="Book categories donut chart">
          <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="#eff6ff" stroke-width="22" />
          ${segments}
          <text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="22" font-weight="800" fill="#0b1f3a">${totalBooks}</text>
          <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#64748b">TOTAL COPIES</text>
        </svg>
      </div>
      <div class="category-bars">${barsHtml}</div>
    `;

    attachChartTooltips(container);
  }

  function attachChartTooltips(root) {
    const tooltip = document.getElementById("chartTooltip");
    root.querySelectorAll("[data-tip]").forEach((el) => {
      el.addEventListener("mouseenter", () => {
        tooltip.innerHTML = el.dataset.tip;
        tooltip.classList.remove("hidden");
      });
      el.addEventListener("mousemove", (e) => {
        tooltip.style.left = `${e.clientX + 12}px`;
        tooltip.style.top = `${e.clientY - 12}px`;
      });
      el.addEventListener("mouseleave", () => {
        tooltip.classList.add("hidden");
      });
    });
  }

  function renderRecentActivities(activities) {
    const tbody = document.getElementById("recentActivitiesBody");
    if (!activities || activities.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No issue activities recorded yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = activities
      .map(
        (tx) => `
        <tr>
          <td><span class="code-chip">${escapeHtml(tx.transaction_code)}</span></td>
          <td>
            <span class="cell-primary">${escapeHtml(tx.book_title)}</span>
            <span class="cell-secondary">${escapeHtml(tx.book_id)}</span>
          </td>
          <td>
            <span class="cell-primary">${escapeHtml(tx.student_name)}</span>
            <span class="cell-secondary">${escapeHtml(tx.student_id)}</span>
          </td>
          <td>${formatDateDisplay(tx.issue_date)}</td>
          <td>${formatDateDisplay(tx.due_date)}</td>
          <td>${statusBadgeHtml(tx)}</td>
          <td class="text-right">
            ${
              tx.status === "issued"
                ? `<button class="btn btn-light-blue btn-sm" data-quick-return="${tx.id}">Return</button>`
                : `<span class="muted">${tx.fine_amount > 0 ? `₹${tx.fine_amount} fine` : "Completed"}</span>`
            }
          </td>
        </tr>
      `
      )
      .join("");

    tbody.querySelectorAll("[data-quick-return]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tx = activities.find((a) => a.id === Number(btn.dataset.quickReturn));
        if (tx) openReturnModal(tx);
      });
    });
  }

  // -------------------- BOOK MANAGEMENT MODULE --------------------
  async function loadBooks() {
    const q = document.getElementById("bookSearchInput").value.trim();
    const category = document.getElementById("bookCategoryFilter").value;
    const availability = document.getElementById("bookAvailabilityFilter").value;

    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (category && category !== "all") params.set("category", category);
    if (availability && availability !== "all") params.set("availability", availability);

    try {
      const data = await apiFetch(`/api/books?${params.toString()}`);
      state.books = data.books;
      state.categories = data.categories;
      populateCategoryDropdown(data.categories, category);
      renderBooksTable(data.books);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function populateCategoryDropdown(categories, selected) {
    const select = document.getElementById("bookCategoryFilter");
    const opts = [`<option value="all">All Categories</option>`].concat(
      categories.map(
        (c) =>
          `<option value="${escapeHtml(c)}" ${c === selected ? "selected" : ""}>${escapeHtml(c)}</option>`
      )
    );
    select.innerHTML = opts.join("");
  }

  function renderBooksTable(books) {
    const tbody = document.getElementById("booksTableBody");
    if (!books || books.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No books match your search criteria.</td></tr>`;
      return;
    }

    tbody.innerHTML = books
      .map((b) => {
        const ratio = b.quantity > 0 ? Math.round((b.available_quantity / b.quantity) * 100) : 0;
        let barClass = "";
        let statusBadge = `<span class="badge badge-success">Available</span>`;
        if (b.available_quantity === 0) {
          barClass = "empty";
          statusBadge = `<span class="badge badge-danger">Out of Stock</span>`;
        } else if (b.available_quantity === 1 && b.quantity > 1) {
          barClass = "low";
          statusBadge = `<span class="badge badge-warning">Low Stock</span>`;
        }

        return `
          <tr>
            <td><span class="code-chip">${escapeHtml(b.book_id)}</span></td>
            <td>
              <span class="cell-primary">${escapeHtml(b.title)}</span>
              <span class="cell-secondary">${escapeHtml(b.publisher)}</span>
            </td>
            <td>${escapeHtml(b.author)}</td>
            <td><span class="badge badge-neutral">${escapeHtml(b.category)}</span></td>
            <td>
              <div class="stock-wrap">
                <span class="stock-numbers">${b.available_quantity} / ${b.quantity} available</span>
                <div class="stock-bar"><div class="stock-bar-fill ${barClass}" style="width:${ratio}%"></div></div>
              </div>
            </td>
            <td>${statusBadge}</td>
            <td class="text-right">
              <div class="row-actions">
                <button class="icon-btn" title="Edit Book" data-edit-book="${b.id}">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                  </svg>
                </button>
                <button class="icon-btn danger" title="Delete Book" data-delete-book="${b.id}">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                </button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-edit-book]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const book = books.find((item) => item.id === Number(btn.dataset.editBook));
        if (book) openBookModal(book);
      });
    });

    tbody.querySelectorAll("[data-delete-book]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const book = books.find((item) => item.id === Number(btn.dataset.deleteBook));
        if (book) confirmDeleteBook(book);
      });
    });
  }

  function suggestNextCode(prefix, items, key) {
    let maxNum = 1000;
    items.forEach((item) => {
      const match = String(item[key] || "").match(/(\d+)$/);
      if (match) {
        maxNum = Math.max(maxNum, Number(match[1]));
      }
    });
    return `${prefix}${maxNum + 1}`;
  }

  function openBookModal(book = null) {
    document.getElementById("bookForm").reset();
    if (book) {
      document.getElementById("bookModalTitle").textContent = "Update Book Information";
      document.getElementById("saveBookBtn").textContent = "Update Book";
      document.getElementById("bookPkInput").value = book.id;
      document.getElementById("bookIdInput").value = book.book_id;
      document.getElementById("bookTitleInput").value = book.title;
      document.getElementById("bookAuthorInput").value = book.author;
      document.getElementById("bookCategoryInput").value = book.category;
      document.getElementById("bookPublisherInput").value = book.publisher;
      document.getElementById("bookQuantityInput").value = book.quantity;
    } else {
      document.getElementById("bookModalTitle").textContent = "Add New Book";
      document.getElementById("saveBookBtn").textContent = "Add Book";
      document.getElementById("bookPkInput").value = "";
      document.getElementById("bookIdInput").value = suggestNextCode("BK-", state.books, "book_id");
      document.getElementById("bookQuantityInput").value = 3;
    }
    openModal("bookModal");
  }

  async function saveBookForm(e) {
    e.preventDefault();
    const pk = document.getElementById("bookPkInput").value;
    const payload = {
      book_id: document.getElementById("bookIdInput").value.trim(),
      title: document.getElementById("bookTitleInput").value.trim(),
      author: document.getElementById("bookAuthorInput").value.trim(),
      category: document.getElementById("bookCategoryInput").value.trim(),
      publisher: document.getElementById("bookPublisherInput").value.trim(),
      quantity: Number(document.getElementById("bookQuantityInput").value),
    };

    try {
      const res = pk
        ? await apiFetch(`/api/books/${pk}`, { method: "PUT", body: JSON.stringify(payload) })
        : await apiFetch("/api/books", { method: "POST", body: JSON.stringify(payload) });

      closeModal("bookModal");
      showToast(res.message);
      loadBooks();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function confirmDeleteBook(book) {
    document.getElementById("deleteModalTitle").textContent = "Delete Book";
    document.getElementById("deleteModalMessage").innerHTML =
      `Are you sure you want to delete <strong>${escapeHtml(book.title)}</strong> (${escapeHtml(book.book_id)})?`;
    state.pendingDeleteAction = async () => {
      const res = await apiFetch(`/api/books/${book.id}`, { method: "DELETE" });
      showToast(res.message);
      loadBooks();
    };
    openModal("deleteModal");
  }

  // -------------------- STUDENT MANAGEMENT MODULE --------------------
  async function loadStudents() {
    const q = document.getElementById("studentSearchInput").value.trim();
    const dept = document.getElementById("studentDeptFilter").value;

    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (dept && dept !== "all") params.set("department", dept);

    try {
      const data = await apiFetch(`/api/students?${params.toString()}`);
      state.students = data.students;
      state.departments = data.departments;
      populateDeptDropdown(data.departments, dept);
      renderStudentsTable(data.students);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function populateDeptDropdown(departments, selected) {
    const select = document.getElementById("studentDeptFilter");
    const opts = [`<option value="all">All Departments</option>`].concat(
      departments.map(
        (d) =>
          `<option value="${escapeHtml(d)}" ${d === selected ? "selected" : ""}>${escapeHtml(d)}</option>`
      )
    );
    select.innerHTML = opts.join("");
  }

  function renderStudentsTable(students) {
    const tbody = document.getElementById("studentsTableBody");
    if (!students || students.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No students match your search criteria.</td></tr>`;
      return;
    }

    tbody.innerHTML = students
      .map(
        (s) => `
        <tr>
          <td><span class="code-chip">${escapeHtml(s.student_id)}</span></td>
          <td>
            <div class="student-cell">
              <div class="avatar-circle">${escapeHtml(getInitials(s.name))}</div>
              <span class="cell-primary">${escapeHtml(s.name)}</span>
            </div>
          </td>
          <td>${escapeHtml(s.department)}</td>
          <td><span class="badge badge-neutral">${escapeHtml(s.year)}</span></td>
          <td>
            <span class="cell-primary">${escapeHtml(s.phone)}</span>
            <span class="cell-secondary">${escapeHtml(s.email)}</span>
          </td>
          <td>
            ${
              s.active_issues_count > 0
                ? `<span class="badge badge-blue">${s.active_issues_count} Active</span>`
                : `<span class="badge badge-neutral">0 Active</span>`
            }
          </td>
          <td class="text-right">
            <div class="row-actions">
              <button class="icon-btn" title="Edit Student" data-edit-student="${s.id}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                </svg>
              </button>
              <button class="icon-btn danger" title="Delete Student" data-delete-student="${s.id}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                </svg>
              </button>
            </div>
          </td>
        </tr>
      `
      )
      .join("");

    tbody.querySelectorAll("[data-edit-student]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const student = students.find((item) => item.id === Number(btn.dataset.editStudent));
        if (student) openStudentModal(student);
      });
    });

    tbody.querySelectorAll("[data-delete-student]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const student = students.find((item) => item.id === Number(btn.dataset.deleteStudent));
        if (student) confirmDeleteStudent(student);
      });
    });
  }

  function openStudentModal(student = null) {
    document.getElementById("studentForm").reset();
    if (student) {
      document.getElementById("studentModalTitle").textContent = "Update Student Details";
      document.getElementById("saveStudentBtn").textContent = "Update Student";
      document.getElementById("studentPkInput").value = student.id;
      document.getElementById("studentIdInput").value = student.student_id;
      document.getElementById("studentNameInput").value = student.name;
      document.getElementById("studentDeptInput").value = student.department;
      document.getElementById("studentYearInput").value = student.year;
      document.getElementById("studentPhoneInput").value = student.phone;
      document.getElementById("studentEmailInput").value = student.email;
    } else {
      document.getElementById("studentModalTitle").textContent = "Register New Student";
      document.getElementById("saveStudentBtn").textContent = "Register Student";
      document.getElementById("studentPkInput").value = "";
      let nextSeq = state.students.length + 1;
      state.students.forEach((s) => {
        const m = String(s.student_id).match(/(\d+)$/);
        if (m) nextSeq = Math.max(nextSeq, Number(m[1]) + 1);
      });
      const yearPrefix = state.today.slice(0, 4);
      document.getElementById("studentIdInput").value = `STU-${yearPrefix}-${String(nextSeq).padStart(3, "0")}`;
    }
    openModal("studentModal");
  }

  async function saveStudentForm(e) {
    e.preventDefault();
    const pk = document.getElementById("studentPkInput").value;
    const payload = {
      student_id: document.getElementById("studentIdInput").value.trim(),
      name: document.getElementById("studentNameInput").value.trim(),
      department: document.getElementById("studentDeptInput").value.trim(),
      year: document.getElementById("studentYearInput").value,
      phone: document.getElementById("studentPhoneInput").value.trim(),
      email: document.getElementById("studentEmailInput").value.trim(),
    };

    try {
      const res = pk
        ? await apiFetch(`/api/students/${pk}`, { method: "PUT", body: JSON.stringify(payload) })
        : await apiFetch("/api/students", { method: "POST", body: JSON.stringify(payload) });

      closeModal("studentModal");
      showToast(res.message);
      loadStudents();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function confirmDeleteStudent(student) {
    document.getElementById("deleteModalTitle").textContent = "Delete Student Record";
    document.getElementById("deleteModalMessage").innerHTML =
      `Are you sure you want to remove <strong>${escapeHtml(student.name)}</strong> (${escapeHtml(student.student_id)}) from registered students?`;
    state.pendingDeleteAction = async () => {
      const res = await apiFetch(`/api/students/${student.id}`, { method: "DELETE" });
      showToast(res.message);
      loadStudents();
    };
    openModal("deleteModal");
  }

  // -------------------- ISSUE BOOKS MODULE --------------------
  async function loadIssueWorkspace() {
    try {
      const [booksRes, studentsRes, dashRes] = await Promise.all([
        apiFetch("/api/books"),
        apiFetch("/api/students"),
        apiFetch("/api/dashboard"),
      ]);
      state.books = booksRes.books;
      state.students = studentsRes.students;
      state.today = dashRes.today;
      updateFineRateUI(dashRes.fine_rate);

      const issueDateEl = document.getElementById("issueDateInput");
      const dueDateEl = document.getElementById("dueDateInput");
      issueDateEl.value = state.today;
      if (!dueDateEl.value || dueDateEl.value < state.today) {
        dueDateEl.value = addDaysIso(state.today, 14);
      }
      dueDateEl.min = state.today;

      populateIssueSelectors();
      updateIssuePreview();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function populateIssueSelectors() {
    const sQuery = document.getElementById("issueStudentFilter").value.trim().toLowerCase();
    const bQuery = document.getElementById("issueBookFilter").value.trim().toLowerCase();

    const sSelect = document.getElementById("issueStudentSelect");
    const prevS = sSelect.value;
    const filteredStudents = state.students.filter(
      (s) =>
        !sQuery ||
        s.student_id.toLowerCase().includes(sQuery) ||
        s.name.toLowerCase().includes(sQuery) ||
        s.department.toLowerCase().includes(sQuery)
    );
    sSelect.innerHTML = [`<option value="">-- Choose a student (${filteredStudents.length}) --</option>`]
      .concat(
        filteredStudents.map(
          (s) =>
            `<option value="${s.id}" ${String(s.id) === prevS ? "selected" : ""}>${escapeHtml(s.student_id)} — ${escapeHtml(s.name)} (${escapeHtml(s.department)})</option>`
        )
      )
      .join("");

    const bSelect = document.getElementById("issueBookSelect");
    const prevB = bSelect.value;
    const filteredBooks = state.books.filter(
      (b) =>
        !bQuery ||
        b.book_id.toLowerCase().includes(bQuery) ||
        b.title.toLowerCase().includes(bQuery) ||
        b.author.toLowerCase().includes(bQuery)
    );
    bSelect.innerHTML = [`<option value="">-- Choose a book (${filteredBooks.length}) --</option>`]
      .concat(
        filteredBooks.map((b) => {
          const disabled = b.available_quantity <= 0 ? "disabled" : "";
          const stockLabel =
            b.available_quantity > 0
              ? `${b.available_quantity}/${b.quantity} avail`
              : "OUT OF STOCK - Unavailable";
          return `<option value="${b.id}" ${disabled} ${String(b.id) === prevB && !disabled ? "selected" : ""}>${escapeHtml(b.book_id)} — ${escapeHtml(b.title)} by ${escapeHtml(b.author)} [${stockLabel}]</option>`;
        })
      )
      .join("");
  }

  function updateIssuePreview() {
    const studentId = Number(document.getElementById("issueStudentSelect").value);
    const bookId = Number(document.getElementById("issueBookSelect").value);
    const issueDate = document.getElementById("issueDateInput").value;
    const dueDate = document.getElementById("dueDateInput").value;

    const student = state.students.find((s) => s.id === studentId);
    const book = state.books.find((b) => b.id === bookId);

    const studentBox = document.getElementById("previewStudentInfo");
    if (student) {
      studentBox.classList.remove("muted");
      studentBox.innerHTML = `${escapeHtml(student.name)} <span class="muted">(${escapeHtml(student.student_id)} &bull; ${escapeHtml(student.department)}, ${escapeHtml(student.year)} &bull; ${student.active_issues_count} active loan${student.active_issues_count === 1 ? "" : "s"})</span>`;
    } else {
      studentBox.classList.add("muted");
      studentBox.textContent = "No student selected";
    }

    const bookBox = document.getElementById("previewBookInfo");
    if (book) {
      bookBox.classList.remove("muted");
      const nextStock = Math.max(0, book.available_quantity - 1);
      bookBox.innerHTML = `${escapeHtml(book.title)} <span class="muted">(${escapeHtml(book.book_id)} &bull; Available: ${book.available_quantity} &rarr; ${nextStock} after issue)</span>`;
    } else {
      bookBox.classList.add("muted");
      bookBox.textContent = "No book selected";
    }

    const dateBox = document.getElementById("previewDateInfo");
    if (issueDate && dueDate) {
      const days = diffDays(dueDate, issueDate);
      dateBox.textContent = `${formatDateDisplay(issueDate)} → ${formatDateDisplay(dueDate)} (${days >= 0 ? `${days} day${days === 1 ? "" : "s"}` : "Invalid range"})`;
    } else {
      dateBox.textContent = "—";
    }
  }

  async function submitIssueForm(e) {
    e.preventDefault();
    const studentPk = document.getElementById("issueStudentSelect").value;
    const bookPk = document.getElementById("issueBookSelect").value;
    const issueDate = document.getElementById("issueDateInput").value;
    const dueDate = document.getElementById("dueDateInput").value;

    if (!studentPk || !bookPk) {
      showToast("Please select both a registered student and an available book.", "error");
      return;
    }

    try {
      const res = await apiFetch("/api/issues", {
        method: "POST",
        body: JSON.stringify({
          student_pk: Number(studentPk),
          book_pk: Number(bookPk),
          issue_date: issueDate,
          due_date: dueDate,
        }),
      });

      showToast(res.message);

      const tx = res.transaction;
      const receipt = document.getElementById("lastIssueReceipt");
      receipt.classList.remove("hidden");
      document.getElementById("receiptTitle").textContent = `${tx.transaction_code} — Book Issued`;
      document.getElementById("receiptDetails").innerHTML = `
        <div><span>Student</span><strong>${escapeHtml(tx.student_name)} (${escapeHtml(tx.student_id)})</strong></div>
        <div><span>Book</span><strong>${escapeHtml(tx.book_title)} (${escapeHtml(tx.book_id)})</strong></div>
        <div><span>Issue Date</span><strong>${formatDateDisplay(tx.issue_date)}</strong></div>
        <div><span>Due Date</span><strong>${formatDateDisplay(tx.due_date)}</strong></div>
      `;

      document.getElementById("issueBookSelect").value = "";
      await loadIssueWorkspace();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // -------------------- RETURN BOOKS MODULE --------------------
  async function loadReturns() {
    const q = document.getElementById("returnSearchInput").value.trim();
    const params = new URLSearchParams({ status: state.returnFilter });
    if (q) params.set("q", q);

    try {
      const data = await apiFetch(`/api/issues?${params.toString()}`);
      state.today = data.today;
      updateFineRateUI(data.fine_rate);
      renderReturnsTable(data.transactions);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function renderReturnsTable(transactions) {
    const tbody = document.getElementById("returnsTableBody");
    if (!transactions || transactions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No matching active issued books found.</td></tr>`;
      return;
    }

    tbody.innerHTML = transactions
      .map((tx) => {
        const fineInfo =
          tx.overdue_days > 0
            ? `<span class="badge badge-danger">${tx.overdue_days}d overdue &bull; ₹${tx.current_fine}</span>`
            : `<span class="badge badge-success">On Time &bull; ₹0</span>`;
        return `
          <tr>
            <td><span class="code-chip">${escapeHtml(tx.transaction_code)}</span></td>
            <td>
              <span class="cell-primary">${escapeHtml(tx.book_title)}</span>
              <span class="cell-secondary">${escapeHtml(tx.book_id)}</span>
            </td>
            <td>
              <span class="cell-primary">${escapeHtml(tx.student_name)}</span>
              <span class="cell-secondary">${escapeHtml(tx.student_id)} &bull; ${escapeHtml(tx.student_department)}</span>
            </td>
            <td>${formatDateDisplay(tx.issue_date)}</td>
            <td>${formatDateDisplay(tx.due_date)}</td>
            <td>${fineInfo}</td>
            <td class="text-right">
              <button class="btn btn-primary btn-sm" data-process-return="${tx.id}">Process Return</button>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-process-return]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tx = transactions.find((t) => t.id === Number(btn.dataset.processReturn));
        if (tx) openReturnModal(tx);
      });
    });
  }

  function openReturnModal(tx) {
    state.pendingReturnTx = tx;
    const returnDateInput = document.getElementById("returnDateInput");
    returnDateInput.value = state.today;
    returnDateInput.min = tx.issue_date;

    document.getElementById("returnSummaryBox").innerHTML = `
      <div><span>Transaction</span><strong>${escapeHtml(tx.transaction_code)}</strong></div>
      <div><span>Student</span><strong>${escapeHtml(tx.student_name)} (${escapeHtml(tx.student_id)})</strong></div>
      <div><span>Book</span><strong>${escapeHtml(tx.book_title)} (${escapeHtml(tx.book_id)})</strong></div>
      <div><span>Issue &rarr; Due</span><strong>${formatDateDisplay(tx.issue_date)} &rarr; ${formatDateDisplay(tx.due_date)}</strong></div>
    `;

    updateReturnFinePreview();
    openModal("returnModal");
  }

  function updateReturnFinePreview() {
    const tx = state.pendingReturnTx;
    if (!tx) return;
    const retDate = document.getElementById("returnDateInput").value || state.today;
    const rate = tx.fine_rate || state.fineRate;
    const overdueDays = Math.max(0, diffDays(retDate, tx.due_date));
    const fine = overdueDays * rate;

    const banner = document.getElementById("returnFineBanner");
    if (overdueDays > 0) {
      banner.className = "fine-banner overdue";
      banner.innerHTML = `<span>Overdue by ${overdueDays} day${overdueDays === 1 ? "" : "s"} (₹${rate}/day)</span><strong>Fine: ₹${fine}</strong>`;
    } else {
      banner.className = "fine-banner ontime";
      banner.innerHTML = `<span>Returned within due date</span><strong>Fine: ₹0</strong>`;
    }
  }

  async function confirmReturnAction() {
    const tx = state.pendingReturnTx;
    if (!tx) return;
    const returnDate = document.getElementById("returnDateInput").value || state.today;

    try {
      const res = await apiFetch(`/api/returns/${tx.id}`, {
        method: "POST",
        body: JSON.stringify({ return_date: returnDate }),
      });

      closeModal("returnModal");
      state.pendingReturnTx = null;
      showToast(res.message);

      if (state.activeView === "dashboard") loadDashboard();
      if (state.activeView === "return") loadReturns();
      if (state.activeView === "history") loadHistory();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // -------------------- ISSUE HISTORY MODULE --------------------
  async function loadHistory() {
    const q = document.getElementById("historySearchInput").value.trim();
    const params = new URLSearchParams({ status: state.historyStatus });
    if (q) params.set("q", q);

    try {
      const data = await apiFetch(`/api/issues?${params.toString()}`);
      state.allTransactions = data.transactions;
      state.today = data.today;
      updateFineRateUI(data.fine_rate);
      renderHistoryTable(data.transactions);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function renderHistoryTable(transactions) {
    const tbody = document.getElementById("historyTableBody");
    if (!transactions || transactions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">No matching transactions found in history.</td></tr>`;
      return;
    }

    tbody.innerHTML = transactions
      .map(
        (tx) => `
        <tr>
          <td><span class="code-chip">${escapeHtml(tx.transaction_code)}</span></td>
          <td>
            <span class="cell-primary">${escapeHtml(tx.student_name)}</span>
            <span class="cell-secondary">${escapeHtml(tx.student_id)} &bull; ${escapeHtml(tx.student_department)}</span>
          </td>
          <td>
            <span class="cell-primary">${escapeHtml(tx.book_title)}</span>
            <span class="cell-secondary">${escapeHtml(tx.book_id)} &bull; ${escapeHtml(tx.book_author)}</span>
          </td>
          <td>${formatDateDisplay(tx.issue_date)}</td>
          <td>${formatDateDisplay(tx.due_date)}</td>
          <td>${tx.return_date ? formatDateDisplay(tx.return_date) : `<span class="muted">Pending</span>`}</td>
          <td><strong>₹${tx.current_fine}</strong></td>
          <td>${statusBadgeHtml(tx)}</td>
        </tr>
      `
      )
      .join("");
  }

  function exportHistoryCsv() {
    const rows = state.allTransactions || [];
    if (rows.length === 0) {
      showToast("No transactions available to export.", "error");
      return;
    }

    const headers = [
      "Transaction ID",
      "Student ID",
      "Student Name",
      "Department",
      "Book ID",
      "Book Title",
      "Author",
      "Issue Date",
      "Due Date",
      "Return Date",
      "Fine (INR)",
      "Status",
    ];
    const csvLines = [headers.join(",")];
    rows.forEach((tx) => {
      const fields = [
        tx.transaction_code,
        tx.student_id,
        tx.student_name,
        tx.student_department,
        tx.book_id,
        tx.book_title,
        tx.book_author,
        tx.issue_date,
        tx.due_date,
        tx.return_date || "",
        tx.current_fine,
        tx.display_status,
      ].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`);
      csvLines.push(fields.join(","));
    });

    const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `library-issue-history-${state.today}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("Issue history exported as CSV.");
  }

  // -------------------- SETTINGS & INITIALIZATION --------------------
  async function saveSettingsForm(e) {
    e.preventDefault();
    const rate = Number(document.getElementById("finePerDayInput").value);
    try {
      const res = await apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ fine_per_day: rate }),
      });
      updateFineRateUI(res.fine_per_day);
      closeModal("settingsModal");
      showToast(res.message);
      switchView(state.activeView);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function bindEvents() {
    // Sidebar navigation
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    document.getElementById("openSidebarBtn").addEventListener("click", openMobileSidebar);
    document.getElementById("closeSidebarBtn").addEventListener("click", closeMobileSidebar);
    document.getElementById("sidebarOverlay").addEventListener("click", closeMobileSidebar);

    document.getElementById("quickIssueNavBtn").addEventListener("click", () => switchView("issue"));
    document.getElementById("viewAllHistoryBtn").addEventListener("click", () => switchView("history"));

    // Modal closers
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.classList.add("hidden");
      });
    });

    // Book Management
    document.getElementById("addBookBtn").addEventListener("click", () => openBookModal(null));
    document.getElementById("bookForm").addEventListener("submit", saveBookForm);
    document.getElementById("bookSearchInput").addEventListener("input", loadBooks);
    document.getElementById("bookCategoryFilter").addEventListener("change", loadBooks);
    document.getElementById("bookAvailabilityFilter").addEventListener("change", loadBooks);

    // Student Management
    document.getElementById("addStudentBtn").addEventListener("click", () => openStudentModal(null));
    document.getElementById("studentForm").addEventListener("submit", saveStudentForm);
    document.getElementById("studentSearchInput").addEventListener("input", loadStudents);
    document.getElementById("studentDeptFilter").addEventListener("change", loadStudents);

    // Issue Books
    document.getElementById("issueStudentFilter").addEventListener("input", populateIssueSelectors);
    document.getElementById("issueBookFilter").addEventListener("input", populateIssueSelectors);
    document.getElementById("issueStudentSelect").addEventListener("change", updateIssuePreview);
    document.getElementById("issueBookSelect").addEventListener("change", updateIssuePreview);
    document.getElementById("dueDateInput").addEventListener("change", updateIssuePreview);
    document.getElementById("issueBookForm").addEventListener("submit", submitIssueForm);

    document.querySelectorAll(".preset-pills .pill-btn").forEach((pill) => {
      pill.addEventListener("click", () => {
        document.querySelectorAll(".preset-pills .pill-btn").forEach((p) => p.classList.remove("active"));
        pill.classList.add("active");
        const days = Number(pill.dataset.days);
        const base = document.getElementById("issueDateInput").value || state.today;
        document.getElementById("dueDateInput").value = addDaysIso(base, days);
        updateIssuePreview();
      });
    });

    // Return Books
    document.getElementById("returnSearchInput").addEventListener("input", loadReturns);
    document.querySelectorAll("#returnFilterTabs .filter-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll("#returnFilterTabs .filter-tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        state.returnFilter = tab.dataset.filter;
        loadReturns();
      });
    });
    document.getElementById("returnDateInput").addEventListener("change", updateReturnFinePreview);
    document.getElementById("confirmReturnBtn").addEventListener("click", confirmReturnAction);

    // Issue History
    document.getElementById("historySearchInput").addEventListener("input", loadHistory);
    document.querySelectorAll("#historyFilterTabs .filter-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll("#historyFilterTabs .filter-tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        state.historyStatus = tab.dataset.status;
        loadHistory();
      });
    });
    document.getElementById("exportHistoryBtn").addEventListener("click", exportHistoryCsv);

    // Delete confirm
    document.getElementById("confirmDeleteBtn").addEventListener("click", async () => {
      if (!state.pendingDeleteAction) return;
      try {
        await state.pendingDeleteAction();
        closeModal("deleteModal");
        state.pendingDeleteAction = null;
      } catch (err) {
        closeModal("deleteModal");
        showToast(err.message, "error");
      }
    });

    // Settings
    document.getElementById("editFineRateBtn").addEventListener("click", () => openModal("settingsModal"));
    document.getElementById("settingsForm").addEventListener("submit", saveSettingsForm);
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    loadDashboard();
  });
})();
