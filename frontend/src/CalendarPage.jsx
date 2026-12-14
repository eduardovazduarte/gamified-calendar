import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import FullCalendar from '@fullcalendar/react';
import themePlugin from '@fullcalendar/react/themes/classic';
import dayGridPlugin from '@fullcalendar/react/daygrid';
import timeGridPlugin from '@fullcalendar/react/timegrid';
import interactionPlugin from '@fullcalendar/react/interaction';
import rrulePlugin from '@fullcalendar/rrule';
import ptLocale from '@fullcalendar/react/locales/pt';

import '@fullcalendar/react/skeleton.css';
import '@fullcalendar/react/themes/classic/theme.css';
import '@fullcalendar/react/themes/classic/palette.css';

import api from './api';
import { useAuth } from './AuthContext';

const emptyForm = {
  title: '',
  description: '',
  start_time: '',
  end_time: '',
  repeat: 'none',
  repeat_until: '',
  base_rrule: '',
  byday: [],
  bymonthday: '',
  calendar_id: '',
  type: 'event',
  all_day: false,
  category_id: '',
  is_optional: false,
};

// A BD devolve "2026-11-03 18:00:00" (sem fuso) -> "2026-11-03T18:00:00"
const toIso = (s) => s.replace(' ', 'T').slice(0, 19);
const toInputFormat = (s) => toIso(s).slice(0, 16);

// Date (hora local) -> "2026-11-10T18:00:00"
const toLocalIso = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

// true se neste dia há mudança de hora (verão/inverno) no fuso do browser
const isClockChangeDay = (date) => {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return start.getTimezoneOffset() !== next.getTimezoneOffset();
};

// "FREQ=WEEKLY;BYDAY=TU,TH" -> { FREQ: 'WEEKLY', BYDAY: 'TU,TH' }
const parseRrule = (rrule) =>
  Object.fromEntries(
    (rrule || '').split(';').filter(Boolean).map((p) => p.split('='))
  );

const WEEKDAYS = [
  ['MO', 'Seg'], ['TU', 'Ter'], ['WE', 'Qua'], ['TH', 'Qui'],
  ['FR', 'Sex'], ['SA', 'Sáb'], ['SU', 'Dom'],
];

const PALETTE = ['#4f46e5', '#16a34a', '#dc2626', '#d97706', '#0891b2', '#c026d3', '#64748b'];

const ICON_SUGGESTIONS = [
  '💪', '📚', '🧘', '🎯', '💰', '🤝', '🏠', '❤️', '🎉', '🎨', '☀️', '🙏',
  '⭐', '💼', '🛒', '✈️', '🍎', '🎵', '🐶', '🧹',
];
const ICON_PATHS = {
  edit: <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />,
  trash: (
    <>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </>
  ),
  close: (
    <>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </>
  ),
};

function SvgIcon({ name }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

// "1, 10, 40, x" -> "1,10" (só dias válidos, de 1 a 31)
const cleanMonthDays = (text) =>
  (text || '')
    .split(',')
    .map((d) => d.trim())
    .filter((d) => /^([1-9]|[12]\d|3[01])$/.test(d))
    .join(',');

// Constrói a RRULE a partir do formulário.
// Mantém parâmetros extra (ex: BYDAY) se a frequência não foi alterada.
const buildRrule = (repeat, untilDate, baseRrule, byday = [], bymonthday = '') => {
  if (repeat === 'none') return null;
  const base = parseRrule(baseRrule);
  const parts = base.FREQ === repeat ? { ...base } : { FREQ: repeat };

  if (repeat === 'WEEKLY') {
    if (byday.length) parts.BYDAY = byday.join(',');
    else delete parts.BYDAY;
  }
  if (repeat === 'MONTHLY') {
    const days = cleanMonthDays(bymonthday);
    if (days) parts.BYMONTHDAY = days;
    else delete parts.BYMONTHDAY;
  }

  if (untilDate) {
    delete parts.COUNT;
    parts.UNTIL = `${untilDate.replace(/-/g, '')}T235959`;
  } else {
    delete parts.UNTIL;
  }
  return Object.entries(parts).map(([k, v]) => `${k}=${v}`).join(';');
};

// "20261231T235959" -> "2026-12-31"
const untilToInput = (until) =>
  until ? `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` : '';

// Converte um evento (como vem da API) nos valores do formulário
const eventToForm = (event) => {
  const rule = parseRrule(event.rrule);
  return {
    title: event.title,
    description: event.description || '',
    calendar_id: event.calendar_id,
    type: event.type || 'event',
    all_day: !!event.all_day,
    category_id: event.category_id || '',
    is_optional: !!event.is_optional,
    start_time: toInputFormat(event.start_time),
    end_time: toInputFormat(event.end_time),
    repeat: rule.FREQ || 'none',
    repeat_until: untilToInput(rule.UNTIL),
    base_rrule: event.rrule || '',
    byday: rule.BYDAY ? rule.BYDAY.split(',') : [],
    bymonthday: rule.BYMONTHDAY || '',
  };
};

const WEEKDAY_NAMES = {
  MO: 'segundas', TU: 'terças', WE: 'quartas', TH: 'quintas',
  FR: 'sextas', SA: 'sábados', SU: 'domingos',
};

// Texto da repetição para a janela de detalhes (null se não repete)
const describeRepeat = (f) => {
  if (f.repeat === 'none') return null;
  let text = {
    DAILY: 'Todos os dias',
    WEEKLY: 'Todas as semanas',
    MONTHLY: 'Todos os meses',
    YEARLY: 'Todos os anos',
  }[f.repeat];
  if (f.repeat === 'WEEKLY' && f.byday.length) {
    text += ` (${f.byday.map((d) => WEEKDAY_NAMES[d]).join(', ')})`;
  }
  const days = cleanMonthDays(f.bymonthday);
  if (f.repeat === 'MONTHLY' && days) text += ` (dias ${days.replace(/,/g, ', ')})`;
  if (f.repeat_until) text += `, até ${f.repeat_until.split('-').reverse().join('/')}`;
  return text;
};

const formatLongDay = (dayIso) =>
  new Date(`${dayIso}T00:00:00`).toLocaleDateString('pt-PT', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });

export default function CalendarPage() {
  const { user, logout } = useAuth();
  const [calendars, setCalendars] = useState([]);
  const [hidden, setHidden] = useState([]);
  const [colorFor, setColorFor] = useState(null);
  const [completions, setCompletions] = useState([]);
  const calendarsRef = useRef([]);
  const hiddenRef = useRef([]);
  const [events, setEvents] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [occurrence, setOccurrence] = useState('');
  const [askDeleteScope, setAskDeleteScope] = useState(false);
  const [categories, setCategories] = useState([]);
  const [hiddenCats, setHiddenCats] = useState([]); // ids escondidos; 0 = "Sem categoria"
  const [notice, setNotice] = useState(null);
  const [editor, setEditor] = useState(null);
  const [mode, setMode] = useState('edit'); // 'view' = detalhes, 'edit' = formulário

  const [stats, setStats] = useState({
    hp: 100,
    max_hp: 100,
    xp: 0,
    level: 1,
    xp_per_level: 100,
    streak: 0,
    best_streak: 0,
    done_today: false,
  });

  const loadCalendars = useCallback(() => {
    api.get('/calendars').then(async (res) => {
      if (res.data.length > 0) {
        setCalendars(res.data);
      } else {
        const created = await api.post('/calendars', { name: 'Calendário Pessoal' });
        setCalendars([created.data]);
      }
    });
  }, []);

  useEffect(() => {
    calendarsRef.current = calendars;
    hiddenRef.current = hidden;
  }, [calendars, hidden]);

  // Eventos de todos os calendários; o filtro por calendário é feito no frontend
  const loadEvents = useCallback(() => {
    api.get('/events').then((res) => setEvents(res.data));
  }, []);

    const loadCompletions = useCallback(() => {
    api.get('/completions').then((res) =>
      setCompletions(res.data.map((c) => `${c.event_id}|${c.occurrence}`))
    );
  }, []);

  const loadStats = useCallback(() => {
    api.get('/stats').then((res) => {
      setStats(res.data);
      // só vem preenchido na primeira leitura do dia, quando o servidor acerta as contas
      if (res.data.settled && res.data.settled.missed > 0) {
        setNotice(res.data.settled);
      }
    });
  }, []);

  const loadCategories = useCallback(() => {
    api.get('/categories').then((res) => setCategories(res.data));
  }, []);

  const isTask = (eventId) =>
    events.some((e) => String(e.id) === String(eventId) && e.type === 'task');

  const isOptional = (eventId) =>
    isTask(eventId) && events.some((e) => String(e.id) === String(eventId) && e.is_optional);

  const categoryIconOf = (eventId) => {
    const ev = events.find((e) => String(e.id) === String(eventId));
    return categories.find((c) => c.id === ev?.category_id)?.icon;
  };

  const isDone = (eventId, date) =>
    isTask(eventId) && completions.includes(`${eventId}|${toLocalIso(date)}`);

  const editingIsTask =
    !!editingId && events.find((e) => e.id === editingId)?.type === 'task';

  useEffect(() => {
    loadCalendars();
    loadEvents();
    loadCompletions();
    loadStats();
    loadCategories();
  }, [loadCalendars, loadEvents, loadCompletions, loadStats, loadCategories]);

  const handleChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const toggleAllDay = (e) => {
    const checked = e.target.checked;
    setForm((f) => {
      const day = f.start_time.slice(0, 10);
      return {
        ...f,
        all_day: checked,
        ...(checked && day ? { start_time: `${day}T00:00`, end_time: `${day}T23:59` } : {}),
      };
    });
  };

  const handleDayChange = (e) => {
    const day = e.target.value;
    setForm((f) => ({
      ...f,
      start_time: day ? `${day}T00:00` : '',
      end_time: day ? `${day}T23:59` : '',
    }));
  };

  const toggleCalendar = (id) =>
  setHidden((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]));

  const soloCalendar = (id) => {
    const onlyThis = calendars.every((c) =>
      c.id === id ? !hidden.includes(c.id) : hidden.includes(c.id)
    );
    setHidden(onlyThis ? [] : calendars.filter((c) => c.id !== id).map((c) => c.id));
  };

    const toggleCategory = (id) =>
    setHiddenCats((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]));

  // ids de todas as categorias, mais o 0 de "Sem categoria"
  const allCategoryIds = () => [...categories.map((c) => c.id), 0];

  const isCategorySolo = (id) =>
    allCategoryIds().length > 1 &&
    !hiddenCats.includes(id) &&
    allCategoryIds().every((x) => x === id || hiddenCats.includes(x));

  const soloCategory = (id) =>
    setHiddenCats(isCategorySolo(id) ? [] : allCategoryIds().filter((x) => x !== id));

    const openCalendarForm = (c = null) =>
    setEditor({
      kind: 'calendar',
      id: c ? c.id : null,
      name: c ? c.name : '',
      color: c ? c.color : PALETTE[calendars.length % PALETTE.length],
      icon: '',
      error: '',
    });

  const openCategoryForm = (c = null) =>
    setEditor({
      kind: 'category',
      id: c ? c.id : null,
      name: c ? c.name : '',
      color: '',
      icon: c ? c.icon : '⭐',
      error: '',
    });

  const saveEditor = (e) => {
    e.preventDefault();
    const name = editor.name.trim();
    if (!name) return;

    const isCalendar = editor.kind === 'calendar';
    const path = isCalendar ? '/calendars' : '/categories';
    const body = isCalendar
      ? { name, color: editor.color }
      : { name, icon: editor.icon.trim() || '⭐' };

    const request = editor.id
      ? api.put(`${path}/${editor.id}`, body)
      : api.post(path, body);

    request
      .then(() => {
        if (isCalendar) loadCalendars();
        else loadCategories();
        setEditor(null);
      })
      .catch(() => setEditor((ed) => ({ ...ed, error: 'Não foi possível guardar. Tenta outra vez.' })));
  };

  const deleteCategory = (c) => {
    if (!window.confirm(`Apagar a categoria "${c.name}"? Os eventos e tarefas dela ficam sem categoria.`)) return;
    api.delete(`/categories/${c.id}`).then(() => {
      setHiddenCats((h) => h.filter((id) => id !== c.id));
      loadCategories();
      loadEvents();
    });
  };

  const toggleDone = (eventId, occ) => {
    const done = completions.includes(`${eventId}|${occ}`);
    const request = done
      ? api.delete(`/events/${eventId}/complete`, { params: { occurrence: occ } })
      : api.post(`/events/${eventId}/complete`, { occurrence: occ });
    return request
      .then(() => {
        loadCompletions();
        loadStats();
        return true;
      })
      .catch(() => {
        alert('Não foi possível atualizar o estado da tarefa.');
        return false;
      });
  };



  const changeCalendarColor = (c, color) => {
    api.put(`/calendars/${c.id}`, { color }).then(() => {
      setColorFor(null);
      loadCalendars();
    });
  };

  const deleteCalendar = (c) => {
    if (calendars.length === 1) {
      alert('Tens de ter pelo menos um calendário.');
      return;
    }
    if (!window.confirm(`Apagar "${c.name}" e todos os seus eventos? Não dá para desfazer.`)) return;
    api.delete(`/calendars/${c.id}`).then(() => {
      setHidden((h) => h.filter((id) => id !== c.id));
      loadCalendars();
      loadEvents();
    });
  };

  const toggleWeekday = (code) =>
    setForm((f) => {
      const set = new Set(f.byday);
      if (set.has(code)) set.delete(code);
      else set.add(code);
      return { ...f, byday: WEEKDAYS.map(([c]) => c).filter((c) => set.has(c)) };
    });

  const getDefaultCalendarId = () => {
    const cals = calendarsRef.current;
    const cal = cals.find((c) => !hiddenRef.current.includes(c.id)) || cals[0];
    return cal ? cal.id : '';
  };

  const openNewEvent = () => {
    setEditingId(null);
    setForm({ ...emptyForm, calendar_id: getDefaultCalendarId() });
    setShowForm(true);
    setMode('edit');
  };

  const handleDateClick = (info) => {
    setEditingId(null);
    setForm({
      ...emptyForm,
      calendar_id: getDefaultCalendarId(),
      start_time: info.dateStr + 'T09:00',
      end_time: info.dateStr + 'T10:00',
    });
    setShowForm(true);
    setMode('edit');
  };



  const handleEventClick = (info) => {
    // clique no ícone da tarefa: conclui/desfaz sem abrir a janela
    if (info.jsEvent.target.closest('.done-icon') && isTask(info.event.id)) {
      toggleDone(info.event.id, toLocalIso(info.event.start));
      return;
    }

    const event = events.find((e) => String(e.id) === info.event.id);
    if (!event) return;
    setEditingId(event.id);
    setOccurrence(toLocalIso(info.event.start));
    setForm(eventToForm(event));
    setMode('view');
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm(emptyForm);
    setOccurrence('');
    setAskDeleteScope(false);
    setMode('edit');
  };

   const handleSubmit = (e) => {
    e.preventDefault();
    const payload = {
      calendar_id: Number(form.calendar_id),
      type: form.type,
      all_day: form.all_day,
      category_id: form.category_id === '' ? null : Number(form.category_id),
      is_optional: form.type === 'task' && form.is_optional,
      title: form.title,
      description: form.description,
      start_time: form.start_time,
      end_time: form.end_time,
      rrule: buildRrule(form.repeat, form.repeat_until, form.base_rrule, form.byday, form.bymonthday),
    };

    const request = editingId
      ? api.put(`/events/${editingId}`, payload)
      : api.post('/events', payload);

    request
      .then(() => {
        loadEvents();
        loadStats();
        closeForm();
      })
      .catch(() => alert('Não foi possível guardar o evento.'));
  };

  const deleteEvent = (scope = 'all') => {
    api
      .delete(`/events/${editingId}`, { params: { scope, occurrence } })
      .then(() => {
        loadEvents();
        closeForm();
      });
  };

  const cancelEdit = () => {
    const event = events.find((e) => e.id === editingId);
    if (event) {
      setForm(eventToForm(event));
      setMode('view');
    } else {
      closeForm();
    }
  };

  const calendarEvents = useMemo(() => {
    const colors = Object.fromEntries(calendars.map((c) => [c.id, c.color]));

    return events
      .filter((e) => !hidden.includes(e.calendar_id) && !hiddenCats.includes(e.category_id ?? 0))
      .map((e) => {
        const start = toIso(e.start_time);
        const end = toIso(e.end_time);
        const color = colors[e.calendar_id];

        if (!e.rrule) {
          if (e.all_day) {
            return { id: String(e.id), title: e.title, start: start.slice(0, 10), allDay: true, color };
          }
          return { id: String(e.id), title: e.title, start, end, allDay: false, color };
        }

        const minutes = Math.round((new Date(end) - new Date(start)) / 60000);
        return {
          id: String(e.id),
          title: e.title,
          rrule: `DTSTART:${start.replace(/[-:]/g, '')}\nRRULE:${e.rrule}`,
          exdate: e.exdates || [],
          duration: e.all_day ? { days: 1 } : { minutes },
          allDay: !!e.all_day,
          color,
        };
      });
  }, [events, calendars, hidden, hiddenCats]);

  const detailCalendar = calendars.find((c) => String(c.id) === String(form.calendar_id));
  const detailCategory = categories.find((c) => String(c.id) === String(form.category_id));
  const detailDone = completions.includes(`${editingId}|${occurrence}`);
  const detailDay = occurrence ? formatLongDay(occurrence.slice(0, 10)) : '';
  const detailRepeat = describeRepeat(form);

  return (
    <div className="page">

      <aside className="sidebar">

        <div className="level-card">
          <div className="level-title">Nível {stats.level}</div>

          <div className="hp-label">❤️ Vida · {stats.hp} / {stats.max_hp}</div>
          <div className="hp-bar">
            <div
              className="hp-fill"
              style={{ width: `${Math.max(0, Math.min(100, (stats.hp / stats.max_hp) * 100))}%` }}
            />
          </div>
          
          <div className="xp-bar">
            <div
              className="xp-fill"
              style={{ width: `${((stats.xp % stats.xp_per_level) / stats.xp_per_level) * 100}%` }}
            />
          </div>
          <div className="xp-text">
            {stats.xp % stats.xp_per_level} / {stats.xp_per_level} XP · {stats.xp} no total
          </div>

          <div className="streak-row">
            <span className="streak-flame">🔥</span>
            <div>
              <div className="streak-count">
                {stats.streak} {stats.streak === 1 ? 'dia seguido' : 'dias seguidos'}
              </div>
              <div className="streak-note">
                {stats.done_today
                  ? 'Hoje já cumpriste'
                  : stats.streak > 0
                    ? 'Conclui uma tarefa hoje para manter a sequência'
                    : 'Conclui uma tarefa para começar'}
                    <br />Recorde: {stats.best_streak}
              </div>
            </div>
          </div>

        </div>

        <h3>Calendários</h3>
          <div className="calendar-list">
            {calendars.map((c) => {
            const muted = hidden.includes(c.id);
            const solo =
              !muted &&
              calendars.length > 1 &&
              calendars.every((o) => o.id === c.id || hidden.includes(o.id));

            return (
              <div key={c.id}>
                <div className={`calendar-item${muted ? ' muted' : ''}`}>
                  <button
                    type="button"
                    className="icon-button"
                    title="Mudar cor"
                    onClick={() => setColorFor(colorFor === c.id ? null : c.id)}
                  >
                    <span className="color-dot" style={{ background: c.color }} />
                  </button>

                  <span className="calendar-name" title={c.name}>{c.name}</span>

                  <button
                    type="button"
                    className={`pill-button${solo ? ' active' : ''}`}
                    title="Solo: ver só este calendário"
                    onClick={() => soloCalendar(c.id)}
                  >
                    !
                  </button>
                  <button
                    type="button"
                    className={`pill-button${muted ? ' active' : ''}`}
                    title={muted ? 'Mostrar este calendário' : 'Silenciar: esconder este calendário'}
                    onClick={() => toggleCalendar(c.id)}
                  >
                    M
                  </button>

                  <span className="row-actions">
                    <button type="button" className="icon-button" title="Renomear" onClick={() => openCalendarForm(c)}>
                      ✎
                    </button>
                    <button type="button" className="icon-button" title="Apagar" onClick={() => deleteCalendar(c)}>
                      🗑
                    </button>
                  </span>
                </div>

                {colorFor === c.id && (
                  <div className="color-swatches">
                    {PALETTE.map((color) => (
                      <button
                        key={color}
                        type="button"
                        className="swatch"
                        style={{ background: color }}
                        onClick={() => changeCalendarColor(c, color)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {hidden.length > 0 && (
          <button type="button" className="link-button" onClick={() => setHidden([])}>
            Mostrar todos
          </button>
        )}
        
        <button type="button" className="btn-secondary" onClick={() => openCalendarForm()}>
          + Novo calendário
        </button>

        <h3 className="sidebar-section">Categorias</h3>

        <div className="category-list">
          {categories.map((c) => {
            const muted = hiddenCats.includes(c.id);
            return (
              <div key={c.id} className={`calendar-item${muted ? ' muted' : ''}`}>
                <span className="category-icon">{c.icon}</span>
                <span className="calendar-name" title={c.name}>{c.name}</span>
                <button
                  type="button"
                  className={`pill-button${isCategorySolo(c.id) ? ' active' : ''}`}
                  title="Solo: ver só esta categoria"
                  onClick={() => soloCategory(c.id)}
                >
                  !
                </button>
                <button
                  type="button"
                  className={`pill-button${muted ? ' active' : ''}`}
                  title={muted ? 'Mostrar esta categoria' : 'Silenciar: esconder esta categoria'}
                  onClick={() => toggleCategory(c.id)}
                >
                  M
                </button>
                <span className="row-actions">
                  <button type="button" className="icon-button" title="Editar" onClick={() => openCategoryForm(c)}>
                    ✎
                  </button>
                  <button type="button" className="icon-button" title="Apagar" onClick={() => deleteCategory(c)}>
                    🗑
                  </button>
                </span>
              </div>
            );
          })}

          <div className={`calendar-item${hiddenCats.includes(0) ? ' muted' : ''}`}>
            <span className="category-icon">○</span>
            <span className="calendar-name">Sem categoria</span>
            <button
              type="button"
              className={`pill-button${isCategorySolo(0) ? ' active' : ''}`}
              title="Solo: ver só os itens sem categoria"
              onClick={() => soloCategory(0)}
            >
              !
            </button>
            <button
              type="button"
              className={`pill-button${hiddenCats.includes(0) ? ' active' : ''}`}
              title="Silenciar: esconder os itens sem categoria"
              onClick={() => toggleCategory(0)}
            >
              M
            </button>
            {/* botões invisíveis, só para reservar o mesmo espaço e alinhar a linha */}
            <span className="row-actions placeholder" aria-hidden="true">
              <button type="button" className="icon-button" tabIndex={-1}>✎</button>
              <button type="button" className="icon-button" tabIndex={-1}>🗑</button>
            </span>
          </div>
        </div>

        {hiddenCats.length > 0 && (
          <button type="button" className="link-button" onClick={() => setHiddenCats([])}>
            Mostrar todas
          </button>
        )}

        <button type="button" className="btn-secondary" onClick={() => openCategoryForm()}>
          + Nova categoria
        </button>
      </aside>

      <div className="calendar-wrapper">
        <FullCalendar
          plugins={[
            themePlugin,
            rrulePlugin,
            dayGridPlugin,
            timeGridPlugin,
            interactionPlugin,
          ]}
          initialView="dayGridMonth"
          locale={ptLocale}
          headerToolbar={{
            left: 'addEvent prev,next today',
            center: 'title',
            right: 'dayGridMonth,timeGridWeek,timeGridDay logout',
          }}
          buttons={{
            addEvent: {
              text: '+ Novo',
              click: openNewEvent,
            },
            logout: {
              text: `Sair (${user.name})`,
              click: logout,
            },
          }}
          buttonClass={(info) =>
            info.isSelected ? 'my-button my-button-active' : 'my-button'
          }
          dayCellClass={(info) =>
            ['my-cell', isClockChangeDay(info.date) ? 'clock-change-day' : ''].filter(Boolean).join(' ')
          }
          dayCellTopClass="my-day-top"
          events={calendarEvents}
          dateClick={handleDateClick}

          eventDisplay="block"
          eventInnerClass="event-inner"
          eventClass={(arg) =>
            [
              arg.event.allDay ? 'event-allday' : 'event-timed',
              isOptional(arg.event.id) ? 'event-optional' : '',
              isDone(arg.event.id, arg.event.start) ? 'event-done' : '',
            ]
              .filter(Boolean)
              .join(' ')
          }
          eventContent={(arg) => {
            const task = isTask(arg.event.id);
            const done = task && isDone(arg.event.id, arg.event.start);
            const icon = categoryIconOf(arg.event.id);

            return (
              <span className="event-line">
                <span className="event-main">
                  {task && (
                    <span className="done-icon">{done ? '✓' : '○'}</span>
                  )}
                  {arg.timeText && <b>{arg.timeText} </b>}
                  {arg.event.title}
                </span>
                {icon && <span className="event-icon">{icon}</span>}
              </span>
            );
          }}
          eventClick={handleEventClick}
          height="100%"
        />
      </div>

      {showForm && (
        <div className="modal-overlay" onClick={mode === 'view' ? closeForm : undefined}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            {mode === 'view' ? (
              <>
                <div className="detail-header">
                  <h3 className="detail-title">{form.title}</h3>
                  <div className="detail-actions">
                    <button type="button" className="icon-button" title="Editar" aria-label="Editar" onClick={() => setMode('edit')}>
                      <SvgIcon name="edit" />
                    </button>
                    <button type="button" className="icon-button danger" title="Apagar" aria-label="Apagar" onClick={() => setAskDeleteScope(true)}>
                      <SvgIcon name="trash" />
                    </button>
                    <button type="button" className="icon-button" title="Fechar" aria-label="Fechar" onClick={closeForm}>
                      <SvgIcon name="close" />
                    </button>
                  </div>
                </div>

                <div className="badges">
                  <span className="badge">
                    {form.type === 'task' ? (form.is_optional ? 'Tarefa opcional' : 'Tarefa') : 'Evento'}
                  </span>
                  {form.type === 'task' && (
                    <span className={`badge ${detailDone ? 'done' : 'pending'}`}>
                      {detailDone ? '✓ Concluída' : 'Por fazer'}
                    </span>
                  )}
                </div>

                <div className="detail-body">
                  <section className="form-section">
                    <h4 className="section-title">Quando</h4>
                    <div className="detail-value">{detailDay}</div>
                    <div className="detail-value muted">
                      {form.all_day
                        ? 'Todo o dia'
                        : `${form.start_time.slice(11, 16)} – ${form.end_time.slice(11, 16)}`}
                    </div>
                  </section>

                  {detailRepeat && (
                    <section className="form-section">
                      <h4 className="section-title">Repetição</h4>
                      <div className="detail-value">{detailRepeat}</div>
                    </section>
                  )}

                  <section className="form-section">
                    <h4 className="section-title">Organização</h4>
                    <div className="two-cols">
                      <div className="detail-field">
                        <span className="detail-label">Calendário</span>
                        <span className="detail-value">
                          {detailCalendar && (
                            <span className="color-dot" style={{ background: detailCalendar.color }} />
                          )}
                          {detailCalendar ? detailCalendar.name : '—'}
                        </span>
                      </div>
                      <div className="detail-field">
                        <span className="detail-label">Categoria</span>
                        <span className={`detail-value${detailCategory ? '' : ' muted'}`}>
                          {detailCategory
                            ? `${detailCategory.icon} ${detailCategory.name}`
                            : 'Sem categoria'}
                        </span>
                      </div>
                    </div>
                  </section>

                  {form.description && (
                    <section className="form-section">
                      <h4 className="section-title">Notas</h4>
                      <div className="detail-value">{form.description}</div>
                    </section>
                  )}
                </div>

                {askDeleteScope ? (
                  <div className="delete-scope">
                    {form.base_rrule ? (
                      <>
                        <p>Apagar evento repetido:</p>
                        <button type="button" className="btn-secondary" onClick={() => deleteEvent('this')}>
                          Só este evento
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => deleteEvent('following')}>
                          Este e os seguintes
                        </button>
                        <button type="button" className="btn-danger" onClick={() => deleteEvent('all')}>
                          Todos os eventos
                        </button>
                      </>
                    ) : (
                      <>
                        <p>Apagar {form.type === 'task' ? 'esta tarefa' : 'este evento'}?</p>
                        <button type="button" className="btn-danger" onClick={() => deleteEvent('all')}>
                          Apagar
                        </button>
                      </>
                    )}
                    <button type="button" className="link-button" onClick={() => setAskDeleteScope(false)}>
                      Voltar
                    </button>
                  </div>
                ) : (
                  <>
                    {editingIsTask && (
                      <button
                        type="button"
                        className={detailDone ? 'btn-secondary btn-block' : 'btn-success btn-block'}
                        onClick={() => toggleDone(editingId, occurrence).then((ok) => ok && closeForm())}
                      >
                        {detailDone
                          ? 'Desfazer conclusão'
                          : form.base_rrule
                            ? 'Concluir esta ocorrência'
                            : 'Concluir tarefa'}
                      </button>
                    )}
                  </>
                )}
              </>
            ) : (
              <form onSubmit={handleSubmit}>
                <h3>
                  {editingId ? 'Editar' : ''} {form.type === 'task' ? 'Nova tarefa' : 'Novo evento'}
                </h3>

                <input
                  className="title-input"
                  name="title"
                  placeholder="Título"
                  value={form.title}
                  onChange={handleChange}
                  required
                  autoFocus
                />

                <div className="segmented">
                  <button
                    type="button"
                    className={form.type === 'event' ? 'active' : ''}
                    onClick={() => setForm({ ...form, type: 'event' })}
                  >
                    Evento
                  </button>
                  <button
                    type="button"
                    className={form.type === 'task' ? 'active' : ''}
                    onClick={() => setForm({ ...form, type: 'task' })}
                  >
                    Tarefa
                  </button>
                </div>

                {form.type === 'task' && (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={form.is_optional}
                      onChange={(e) => setForm({ ...form, is_optional: e.target.checked })}
                    />
                    Opcional (sem XP nem vida)
                  </label>
                )}

                <section className="form-section">
                  <h4 className="section-title">Quando</h4>
                  <label className="check-row">
                    <input type="checkbox" checked={form.all_day} onChange={toggleAllDay} />
                    Todo o dia
                  </label>
                  {form.all_day ? (
                    <label>Data
                      <input type="date" value={form.start_time.slice(0, 10)} onChange={handleDayChange} required />
                    </label>
                  ) : (
                    <div className="two-cols">
                      <label>Início
                        <input type="datetime-local" name="start_time" value={form.start_time} onChange={handleChange} required />
                      </label>
                      <label>Fim
                        <input type="datetime-local" name="end_time" value={form.end_time} onChange={handleChange} required />
                      </label>
                    </div>
                  )}
                </section>

                <section className="form-section">
                  <h4 className="section-title">Repetição</h4>
                  <select
                    name="repeat"
                    aria-label="Repetição"
                    value={form.repeat}
                    onChange={handleChange}
                  >
                    <option value="none">Não repete</option>
                    <option value="DAILY">Todos os dias</option>
                    <option value="WEEKLY">Todas as semanas</option>
                    <option value="MONTHLY">Todos os meses</option>
                    <option value="YEARLY">Todos os anos</option>
                  </select>

                  {form.repeat === 'WEEKLY' && (
                    <div className="weekday-picker">
                      {WEEKDAYS.map(([code, label]) => (
                        <label key={code}>
                          <input
                            type="checkbox"
                            checked={form.byday.includes(code)}
                            onChange={() => toggleWeekday(code)}
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                  )}

                  {form.repeat === 'MONTHLY' && (
                    <label>Dias do mês (ex: 1,10)
                      <input
                        name="bymonthday"
                        placeholder="Vazio = mesmo dia do evento"
                        value={form.bymonthday}
                        onChange={handleChange}
                      />
                    </label>
                  )}

                  {form.repeat !== 'none' && (
                    <label>Até (opcional)
                      <input type="date" name="repeat_until" value={form.repeat_until} onChange={handleChange} />
                    </label>
                  )}
                </section>

                <section className="form-section">
                  <h4 className="section-title">Organização</h4>
                  <div className="two-cols">
                    <label>Calendário
                      <select name="calendar_id" value={form.calendar_id} onChange={handleChange}>
                        {calendars.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                    </label>
                    <label>Categoria
                      <select name="category_id" value={form.category_id} onChange={handleChange}>
                        <option value="">Sem categoria</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>

                <section className="form-section">
                  <h4 className="section-title">Notas</h4>
                  <textarea
                    name="description"
                    rows={2}
                    placeholder="Descrição (opcional)"
                    value={form.description}
                    onChange={handleChange}
                  />
                </section>

                <div className="modal-actions">
                  <button type="submit" className="btn-primary">
                    {editingId ? 'Guardar' : 'Criar'}
                  </button>
                  <button type="button" className="btn-secondary" onClick={cancelEdit}>
                    Cancelar
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div className="modal-overlay" onClick={() => setNotice(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{notice.deaths > 0 ? '💀 Ficaste sem vida' : '💔 Perdeste vida'}</h3>
            <p className="notice-text">
              {notice.missed} {notice.missed === 1 ? 'tarefa ficou' : 'tarefas ficaram'} por concluir.
              Perdeste {notice.hp_lost} de vida.
            </p>
            {notice.deaths > 0 && (
              <p className="notice-text">
                {notice.levels_lost > 0
                  ? `Desceste ${notice.levels_lost} ${notice.levels_lost === 1 ? 'nível' : 'níveis'} e a vida voltou ao máximo.`
                  : 'O XP voltou a zero e a vida ao máximo.'}
              </p>
            )}
            <div className="modal-actions">
              <button type="button" className="btn-primary" onClick={() => setNotice(null)}>
                Percebido
              </button>
            </div>
          </div>
        </div>
      )}

            {editor && (
        <div className="modal-overlay" onClick={() => setEditor(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>
              {editor.id ? 'Editar' : ''}{' '}
              {editor.kind === 'calendar' ? 'Novo calendário' : 'Nova categoria'}
            </h3>
            <form onSubmit={saveEditor}>
              <label>Nome
                <input
                  value={editor.name}
                  onChange={(e) => setEditor({ ...editor, name: e.target.value, error: '' })}
                  placeholder={editor.kind === 'calendar' ? 'Ex: Trabalho' : 'Ex: Viagens'}
                  maxLength={100}
                  autoFocus
                  required
                />
              </label>

              {editor.kind === 'calendar' ? (
                <div>
                  <span className="form-label">Cor</span>
                  <div className="color-swatches picker">
                    {PALETTE.map((color) => (
                      <button
                        key={color}
                        type="button"
                        className={`swatch${editor.color === color ? ' selected' : ''}`}
                        style={{ background: color }}
                        onClick={() => setEditor({ ...editor, color })}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <div>
                  <label>Ícone (um emoji)
                    <input
                      value={editor.icon}
                      onChange={(e) => setEditor({ ...editor, icon: e.target.value })}
                      maxLength={16}
                    />
                  </label>
                  <div className="icon-suggestions">
                    {ICON_SUGGESTIONS.map((icon) => (
                      <button
                        key={icon}
                        type="button"
                        className={`icon-suggestion${editor.icon === icon ? ' selected' : ''}`}
                        onClick={() => setEditor({ ...editor, icon })}
                      >
                        {icon}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {editor.error && <div className="auth-error">{editor.error}</div>}

              <div className="modal-actions">
                <button type="submit" className="btn-primary">
                  {editor.id ? 'Guardar' : 'Criar'}
                </button>
                <button type="button" className="btn-secondary" onClick={() => setEditor(null)}>
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}