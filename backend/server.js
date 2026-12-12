const express = require('express');
const cors = require('cors');
require('dotenv').config();
const pool = require('./db');
const { router: authRouter, requireAuth } = require('./auth');
const { rrulestr } = require('rrule');

const app = express();
app.use(cors());
app.use(express.json());

// Rotas públicas
app.use('/api/auth', authRouter);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Tudo o que vem a seguir exige login
app.use('/api/calendars', requireAuth);
app.use('/api/events', requireAuth);
app.use('/api/categories', requireAuth);

// Verifica se um calendário pertence ao utilizador
async function ownsCalendar(calendarId, userId) {
  const result = await pool.query(
    'SELECT 1 FROM calendars WHERE id = $1 AND owner_id = $2',
    [calendarId, userId]
  );
  return result.rowCount > 0;
}

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

// ---------- CALENDÁRIOS ----------

// Listar os calendários do utilizador
app.get('/api/calendars', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM calendars WHERE owner_id = $1 ORDER BY id',
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao buscar calendários' });
  }
});

app.post('/api/calendars', async (req, res) => {
  const { name, color } = req.body;
  if (!name) {
    return res.status(400).json({ error: 'O nome é obrigatório' });
  }
  if (color && !COLOR_PATTERN.test(color)) {
    return res.status(400).json({ error: 'Cor inválida' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO calendars (name, owner_id, color)
       VALUES ($1, $2, COALESCE($3, '#4f46e5')) RETURNING *`,
      [name, req.user.id, color || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao criar calendário' });
  }
});

app.put('/api/calendars/:id', async (req, res) => {
  const { name, color } = req.body;
  if (color && !COLOR_PATTERN.test(color)) {
    return res.status(400).json({ error: 'Cor inválida' });
  }
  try {
    const result = await pool.query(
      `UPDATE calendars
       SET name = COALESCE($1, name), color = COALESCE($2, color)
       WHERE id = $3 AND owner_id = $4 RETURNING *`,
      [name || null, color || null, req.params.id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Calendário não encontrado' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao editar calendário' });
  }
});


// Apagar calendário (e os seus eventos)
app.delete('/api/calendars/:id', async (req, res) => {
  try {
    if (!(await ownsCalendar(req.params.id, req.user.id))) {
      return res.status(404).json({ error: 'Calendário não encontrado' });
    }
    await pool.query('DELETE FROM events WHERE calendar_id = $1', [req.params.id]);
    await pool.query('DELETE FROM calendars WHERE id = $1', [req.params.id]);
    res.json({ message: 'Calendário apagado com sucesso' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao apagar calendário' });
  }
});

const RRULE_PATTERN = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/;
const EVENT_TYPES = ['event', 'task'];

function normalizeRrule(value) {
  if (value === undefined || value === null || value === '') return null;
  return typeof value === 'string' && RRULE_PATTERN.test(value) ? value : false;
}

// ---------- CATEGORIAS (roda da vida) ----------

const DEFAULT_CATEGORIES = [
  ['Saúde e disposição', '💪'],
  ['Desenvolvimento intelectual', '📚'],
  ['Equilíbrio emocional', '🧘'],
  ['Realização e propósito', '🎯'],
  ['Recursos financeiros', '💰'],
  ['Contribuição social', '🤝'],
  ['Família', '🏠'],
  ['Relacionamento amoroso', '❤️'],
  ['Vida social', '🎉'],
  ['Lazer e hobbies', '🎨'],
  ['Plenitude e felicidade', '☀️'],
  ['Espiritualidade', '🙏'],
];

// Cria as 12 categorias por defeito, uma única vez por utilizador.
// O FOR UPDATE faz com que dois pedidos em simultâneo não criem duplicados.
async function seedCategoriesOnce(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await client.query(
      'SELECT categories_seeded FROM users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    if (user.rows.length > 0 && !user.rows[0].categories_seeded) {
      for (const [name, icon] of DEFAULT_CATEGORIES) {
        await client.query(
          'INSERT INTO categories (owner_id, name, icon) VALUES ($1, $2, $3)',
          [userId, name, icon]
        );
      }
      await client.query('UPDATE users SET categories_seeded = true WHERE id = $1', [userId]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Verifica se uma categoria pertence ao utilizador
async function ownsCategory(categoryId, userId) {
  const result = await pool.query(
    'SELECT 1 FROM categories WHERE id = $1 AND owner_id = $2',
    [categoryId, userId]
  );
  return result.rowCount > 0;
}

app.get('/api/categories', async (req, res) => {
  try {
    await seedCategoriesOnce(req.user.id);
    const result = await pool.query(
      'SELECT * FROM categories WHERE owner_id = $1 ORDER BY id',
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao buscar categorias' });
  }
});

app.post('/api/categories', async (req, res) => {
  const name = (req.body.name || '').trim();
  const icon = (req.body.icon || '⭐').trim();
  if (!name) {
    return res.status(400).json({ error: 'O nome é obrigatório' });
  }
  if (icon.length > 16) {
    return res.status(400).json({ error: 'Ícone inválido' });
  }
  try {
    const result = await pool.query(
      'INSERT INTO categories (owner_id, name, icon) VALUES ($1, $2, $3) RETURNING *',
      [req.user.id, name, icon]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao criar categoria' });
  }
});

app.put('/api/categories/:id', async (req, res) => {
  const name = (req.body.name || '').trim() || null;
  const icon = (req.body.icon || '').trim() || null;
  if (icon && icon.length > 16) {
    return res.status(400).json({ error: 'Ícone inválido' });
  }
  try {
    const result = await pool.query(
      `UPDATE categories
       SET name = COALESCE($1, name), icon = COALESCE($2, icon)
       WHERE id = $3 AND owner_id = $4 RETURNING *`,
      [name, icon, req.params.id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Categoria não encontrada' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao editar categoria' });
  }
});

// Os itens da categoria não são apagados: ficam sem categoria (ON DELETE SET NULL)
app.delete('/api/categories/:id', async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM categories WHERE id = $1 AND owner_id = $2 RETURNING id',
      [req.params.id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Categoria não encontrada' });
    }
    res.json({ message: 'Categoria apagada com sucesso' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao apagar categoria' });
  }
});

// ---------- EVENTOS ----------

// Listar eventos de um calendário
app.get('/api/events/:calendar_id', async (req, res) => {
  try {
    if (!(await ownsCalendar(req.params.calendar_id, req.user.id))) {
      return res.status(404).json({ error: 'Calendário não encontrado' });
    }
    const result = await pool.query(
      'SELECT * FROM events WHERE calendar_id = $1 ORDER BY start_time',
      [req.params.calendar_id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao buscar eventos' });
  }
});

// Todos os eventos de todos os calendários do utilizador
app.get('/api/events', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT e.*
       FROM events e
       JOIN calendars c ON c.id = e.calendar_id
       WHERE c.owner_id = $1
       ORDER BY e.start_time`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao buscar eventos' });
  }
});

// Criar evento
app.post('/api/events', async (req, res) => {
  const { calendar_id, title, description, start_time, end_time } = req.body;
  const rrule = normalizeRrule(req.body.rrule);
  if (rrule === false) {
    return res.status(400).json({ error: 'Regra de repetição inválida' });
  }
  const type = req.body.type || 'event';
  if (!EVENT_TYPES.includes(type)) {
    return res.status(400).json({ error: 'Tipo inválido' });
  }
  const allDay = req.body.all_day === true;
  const isOptional = type === 'task' && req.body.is_optional === true;

  // category_id é opcional: vazio ou null = sem categoria
  const categoryId =
    req.body.category_id == null || req.body.category_id === ''
      ? null
      : Number(req.body.category_id);
  if (categoryId !== null && !Number.isInteger(categoryId)) {
    return res.status(400).json({ error: 'Categoria inválida' });
  }

  try {
    if (!(await ownsCalendar(calendar_id, req.user.id))) {
      return res.status(404).json({ error: 'Calendário não encontrado' });
    }
    if (categoryId !== null && !(await ownsCategory(categoryId, req.user.id))) {
      return res.status(404).json({ error: 'Categoria não encontrada' });
    }
    const result = await pool.query(
      `INSERT INTO events (calendar_id, title, description, start_time, end_time, rrule, type, all_day, category_id, is_optional)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [calendar_id, title, description, start_time, end_time, rrule, type, allDay, categoryId, isOptional]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao criar evento' });
  }
});

// Editar evento
app.put('/api/events/:id', async (req, res) => {
  const { title, description, start_time, end_time } = req.body;
  const rrule = normalizeRrule(req.body.rrule);
  if (rrule === false) {
    return res.status(400).json({ error: 'Regra de repetição inválida' });
  }

  // type, calendar_id, all_day e is_optional são opcionais: se não vierem, mantêm-se
  const type = req.body.type || null;
  if (type !== null && !EVENT_TYPES.includes(type)) {
    return res.status(400).json({ error: 'Tipo inválido' });
  }
  const calendarId = req.body.calendar_id == null ? null : Number(req.body.calendar_id);
  if (calendarId !== null && !Number.isInteger(calendarId)) {
    return res.status(400).json({ error: 'Calendário inválido' });
  }
  const allDay = typeof req.body.all_day === 'boolean' ? req.body.all_day : null;
  const isOptional = typeof req.body.is_optional === 'boolean' ? req.body.is_optional : null;

  // category_id: se o campo não vier, mantém-se; se vier vazio ou null, tira a categoria
  const hasCategory = 'category_id' in req.body;
  const categoryId =
    !hasCategory || req.body.category_id == null || req.body.category_id === ''
      ? null
      : Number(req.body.category_id);
  if (categoryId !== null && !Number.isInteger(categoryId)) {
    return res.status(400).json({ error: 'Categoria inválida' });
  }

  try {
    if (calendarId !== null && !(await ownsCalendar(calendarId, req.user.id))) {
      return res.status(404).json({ error: 'Calendário não encontrado' });
    }
    if (categoryId !== null && !(await ownsCategory(categoryId, req.user.id))) {
      return res.status(404).json({ error: 'Categoria não encontrada' });
    }

    // estado antes de atualizar (para acertar o XP depois)
    const before = await pool.query(
      `SELECT e.type, e.is_optional,
              (SELECT count(*) FROM event_completions ec WHERE ec.event_id = e.id)::int AS done
       FROM events e
       JOIN calendars c ON c.id = e.calendar_id
       WHERE e.id = $1 AND c.owner_id = $2`,
      [req.params.id, req.user.id]
    );
    if (before.rows.length === 0) {
      return res.status(404).json({ error: 'Evento não encontrado' });
    }
    const old = before.rows[0];

    const result = await pool.query(
      `UPDATE events
       SET title = $1, description = $2, start_time = $3, end_time = $4, rrule = $5,
           calendar_id = COALESCE($6, calendar_id),
           type = COALESCE($7, type),
           all_day = COALESCE($8, all_day),
           category_id = CASE WHEN $9::boolean THEN $10::int ELSE category_id END,
           is_optional = COALESCE($11::boolean, is_optional)
       WHERE id = $12
         AND calendar_id IN (SELECT id FROM calendars WHERE owner_id = $13)
       RETURNING *`,
      [title, description, start_time, end_time, rrule, calendarId, type, allDay,
       hasCategory, categoryId, isOptional, req.params.id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Evento não encontrado' });
    }
    const updated = result.rows[0];

    // um evento não se conclui: se deixou de ser tarefa, apaga as conclusões
    if (updated.type === 'event') {
      await pool.query('DELETE FROM event_completions WHERE event_id = $1', [updated.id]);
    }

    // o XP acompanha o que "conta": só as tarefas que não são opcionais
    const counted = (t, optional) => (t === 'task' && !optional ? old.done : 0);
    const delta =
      (counted(updated.type, updated.is_optional) - counted(old.type, old.is_optional)) *
      XP_PER_TASK;
    if (delta !== 0) {
      await addXp(req.user.id, delta);
    }

    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao editar evento' });
  }
});

// ---------- APAGAR EVENTOS (com repetições) ----------

const OCCURRENCE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

// "2026-11-10" -> "2026-11-09"
function dayBefore(isoDay) {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Põe um UNTIL na regra. O COUNT sai, porque não pode coexistir com o UNTIL.
function rruleWithUntil(rrule, untilDay) {
  const parts = rrule
    .split(';')
    .filter(Boolean)
    .map((p) => p.split('='))
    .filter(([key]) => key !== 'COUNT' && key !== 'UNTIL');
  parts.push(['UNTIL', `${untilDay.replace(/-/g, '')}T235959`]);
  return parts.map(([key, value]) => `${key}=${value}`).join(';');
}

app.delete('/api/events/:id', async (req, res) => {
  try {
    const scope = req.query.scope || 'all';
    const occurrence = req.query.occurrence;

    // Procura o evento (só se for do utilizador autenticado)
    const found = await pool.query(
      `SELECT *, to_char(start_time, 'YYYY-MM-DD') AS start_day
       FROM events
       WHERE id = $1
         AND calendar_id IN (SELECT id FROM calendars WHERE owner_id = $2)`,
      [req.params.id, req.user.id]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ error: 'Evento não encontrado' });
    }
    const event = found.rows[0];

    // "só esta" e "esta e seguintes" só fazem sentido em eventos repetidos
    if ((scope === 'this' || scope === 'following') && event.rrule) {
      if (!OCCURRENCE_PATTERN.test(occurrence || '')) {
        return res.status(400).json({ error: 'Ocorrência inválida' });
      }

      if (scope === 'this') {
        await pool.query(
          'UPDATE events SET exdates = array_append(exdates, $1) WHERE id = $2',
          [occurrence, event.id]
        );
        return res.json({ message: 'Ocorrência apagada com sucesso' });
      }

      // scope === 'following': corta a série no dia anterior
      const untilDay = dayBefore(occurrence.slice(0, 10));
      if (untilDay >= event.start_day) {
        await pool.query('UPDATE events SET rrule = $1 WHERE id = $2', [
          rruleWithUntil(event.rrule, untilDay),
          event.id,
        ]);
        return res.json({ message: 'Ocorrências apagadas com sucesso' });
      }
      // se não sobra nenhuma ocorrência antes desta, apaga o evento todo
    }

    await pool.query('DELETE FROM events WHERE id = $1', [event.id]);
    res.json({ message: 'Evento apagado com sucesso' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao apagar evento' });
  }
});

const PORT = process.env.PORT || 3000;

// ---------- CONCLUSÃO DE EVENTOS ----------

// Verifica se um evento pertence ao utilizador
async function ownsEvent(eventId, userId) {
  const result = await pool.query(
    `SELECT 1 FROM events e
     JOIN calendars c ON c.id = e.calendar_id
     WHERE e.id = $1 AND c.owner_id = $2`,
    [eventId, userId]
  );
  return result.rowCount > 0;
}

// Devolve a tarefa do utilizador (só as tarefas se concluem), ou null
async function getTask(eventId, userId) {
  const result = await pool.query(
    `SELECT e.is_optional
     FROM events e
     JOIN calendars c ON c.id = e.calendar_id
     WHERE e.id = $1 AND c.owner_id = $2 AND e.type = 'task'`,
    [eventId, userId]
  );
  return result.rows[0] || null;
}

const XP_PER_TASK = 10;
const XP_PER_LEVEL = 100;
const MAX_HP = 100;
const HP_PER_MISS = 10;
const MAX_SETTLE_DAYS = 30;

//dias com conclusões
function calcStreaks(days, today) {
  const toNum = (d) => Math.round(new Date(`${d}T00:00:00Z`).getTime() / 86400000);
  const nums = days.map(toNum);
  const todayNum = toNum(today);

  // melhor sequência de sempre
  let best = 0;
  let run = 0;
  for (let i = 0; i < nums.length; i++) {
    run = i > 0 && nums[i - 1] - nums[i] === 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }

  // sequência atual: viva se o último dia foi hoje ou ontem
  let current = 0;
  if (nums.length > 0 && (nums[0] === todayNum || nums[0] === todayNum - 1)) {
    current = 1;
    for (let i = 1; i < nums.length && nums[i - 1] - nums[i] === 1; i++) current++;
  }

  return { streak: current, best_streak: best, done_today: nums[0] === todayNum };
}

// Calcula o XP ao utilizador e recalcula o nível. Ao subir de nível, a vida enche.
// Com delta 0 só devolve o estado atual.
async function addXp(userId, delta) {
  const result = await pool.query(
    `UPDATE users
     SET xp = GREATEST(COALESCE(xp, 0) + $1::int, 0),
         level = (GREATEST(COALESCE(xp, 0) + $1::int, 0) / $2::int) + 1,
         hp = CASE
                WHEN (GREATEST(COALESCE(xp, 0) + $1::int, 0) / $2::int) + 1 > COALESCE(level, 1)
                THEN $4::int
                ELSE hp
              END
     WHERE id = $3
     RETURNING xp, level, hp`,
    [delta, XP_PER_LEVEL, userId, MAX_HP]
  );
  return result.rows[0];
}

// Acerta a vida: cada ocorrência de tarefa que passou sem ser concluída tira vida.
// Corre uma vez por dia (o FOR UPDATE impede que dois pedidos em simultâneo a apliquem duas vezes).
async function settleMissedTasks(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const u = await client.query(
      `SELECT COALESCE(xp, 0) AS xp, COALESCE(hp, $2::int) AS hp,
              to_char(hp_checked_on, 'YYYY-MM-DD') AS from_day,
              to_char(CURRENT_DATE, 'YYYY-MM-DD') AS today
       FROM users WHERE id = $1 FOR UPDATE`,
      [userId, MAX_HP]
    );
    if (u.rows.length === 0) {
      await client.query('COMMIT');
      return { missed: 0, hp_lost: 0, deaths: 0, levels_lost: 0 };
    }
    const { today, from_day } = u.rows[0];
    let { xp, hp } = u.rows[0];

    const levelBefore = Math.floor(xp / XP_PER_LEVEL) + 1;
    let deaths = 0;

    if (from_day >= today) {
      await client.query('COMMIT');
      return { missed: 0, hp_lost: 0, deaths: 0, levels_lost: 0 };
    }

    // não acertar mais do que MAX_SETTLE_DAYS dias de uma vez
    const dayNum = (d) => Math.round(new Date(`${d}T00:00:00Z`).getTime() / 86400000);
    const earliest = new Date((dayNum(today) - MAX_SETTLE_DAYS) * 86400000)
      .toISOString()
      .slice(0, 10);
    const fromDay = from_day < earliest ? earliest : from_day;
    const windowStart = `${fromDay}T00:00:00`;
    const windowEnd = `${today}T00:00:00`; // exclusivo: hoje ainda não passou

    // tarefas que contam (não opcionais) e as ocorrências já concluídas
    const tasks = await client.query(
      `SELECT e.id, e.rrule, COALESCE(e.exdates, '{}') AS exdates,
              to_char(e.start_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS start_iso,
              to_char(e.start_time, 'YYYYMMDD"T"HH24MISS') AS start_rrule
       FROM events e
       JOIN calendars c ON c.id = e.calendar_id
       WHERE c.owner_id = $1 AND e.type = 'task' AND e.is_optional = false`,
      [userId]
    );
    const completions = await client.query(
      `SELECT ec.event_id, ec.occurrence
       FROM event_completions ec
       JOIN events e ON e.id = ec.event_id
       JOIN calendars c ON c.id = e.calendar_id
       WHERE c.owner_id = $1`,
      [userId]
    );
    const done = new Set(completions.rows.map((r) => `${r.event_id}|${r.occurrence}`));

    // ocorrências dentro da janela, sem as apagadas nem as concluídas
    const missed = [];
    for (const t of tasks.rows) {
      let occurrences;
      if (t.rrule) {
        const rule = rrulestr(`DTSTART:${t.start_rrule}\nRRULE:${t.rrule}`);
        occurrences = rule
          .between(new Date(`${fromDay}T00:00:00Z`), new Date(`${today}T00:00:00Z`), true)
          .map((d) => d.toISOString().slice(0, 19));
      } else {
        occurrences = [t.start_iso];
      }
      for (const occ of occurrences) {
        if (occ < windowStart || occ >= windowEnd) continue;
        if (t.exdates.includes(occ)) continue;
        if (done.has(`${t.id}|${occ}`)) continue;
        missed.push(occ);
      }
    }
    missed.sort();

    // aplica as perdas por ordem; aos 0 de vida desce um nível e a vida volta ao máximo
    for (let i = 0; i < missed.length; i++) {
      hp -= HP_PER_MISS;
      if (hp <= 0) {
        deaths += 1;
        xp = Math.max(0, (Math.floor(xp / XP_PER_LEVEL) - 1) * XP_PER_LEVEL);
        hp = MAX_HP;
      }
    }

    await client.query(
      `UPDATE users SET xp = $1, level = $2, hp = $3, hp_checked_on = CURRENT_DATE WHERE id = $4`,
      [xp, Math.floor(xp / XP_PER_LEVEL) + 1, hp, userId]
    );
    await client.query('COMMIT');
    return {
      missed: missed.length,
      hp_lost: missed.length * HP_PER_MISS,
      deaths,
      levels_lost: levelBefore - (Math.floor(xp / XP_PER_LEVEL) + 1),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Todas as conclusões do utilizador
app.get('/api/completions', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ec.event_id, ec.occurrence
       FROM event_completions ec
       JOIN events e ON e.id = ec.event_id
       JOIN calendars c ON c.id = e.calendar_id
       WHERE c.owner_id = $1`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao buscar conclusões' });
  }
});

// Marcar uma ocorrência de uma tarefa como concluída (dá XP, exceto nas opcionais)
app.post('/api/events/:id/complete', async (req, res) => {
  const { occurrence } = req.body;
  if (!OCCURRENCE_PATTERN.test(occurrence || '')) {
    return res.status(400).json({ error: 'Ocorrência inválida' });
  }
  try {
    const task = await getTask(req.params.id, req.user.id);
    if (!task) {
      return res.status(404).json({ error: 'Tarefa não encontrada' });
    }
    const inserted = await pool.query(
      `INSERT INTO event_completions (event_id, occurrence)
       VALUES ($1, $2)
       ON CONFLICT (event_id, occurrence) DO NOTHING
       RETURNING id`,
      [req.params.id, occurrence]
    );
    const xp = task.is_optional ? 0 : XP_PER_TASK;
    const stats = await addXp(req.user.id, inserted.rowCount > 0 ? xp : 0);
    res.status(201).json({ message: 'Tarefa concluída', ...stats });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao concluir tarefa' });
  }
});

// Desmarcar uma ocorrência (retira o XP, exceto nas opcionais)
app.delete('/api/events/:id/complete', async (req, res) => {
  const occurrence = req.query.occurrence;
  if (!OCCURRENCE_PATTERN.test(occurrence || '')) {
    return res.status(400).json({ error: 'Ocorrência inválida' });
  }
  try {
    const task = await getTask(req.params.id, req.user.id);
    if (!task) {
      return res.status(404).json({ error: 'Tarefa não encontrada' });
    }
    const removed = await pool.query(
      'DELETE FROM event_completions WHERE event_id = $1 AND occurrence = $2 RETURNING id',
      [req.params.id, occurrence]
    );
    const xp = task.is_optional ? 0 : XP_PER_TASK;
    const stats = await addXp(req.user.id, removed.rowCount > 0 ? -xp : 0);
    res.json({ message: 'Conclusão removida', ...stats });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao remover conclusão' });
  }
});

// XP, nível, vida e sequências do utilizador
app.get('/api/stats', requireAuth, async (req, res) => {
  try {
    const settled = await settleMissedTasks(req.user.id);
    const user = await pool.query(
      `SELECT COALESCE(xp, 0) AS xp, COALESCE(level, 1) AS level,
              COALESCE(hp, 100) AS hp, COALESCE(best_streak, 0) AS saved_best
       FROM users WHERE id = $1`,
      [req.user.id]
    );
    const daysResult = await pool.query(
      `SELECT DISTINCT to_char(ec.completed_at, 'YYYY-MM-DD') AS day
       FROM event_completions ec
       JOIN events e ON e.id = ec.event_id
       JOIN calendars c ON c.id = e.calendar_id
       WHERE c.owner_id = $1 AND e.is_optional = false
       ORDER BY day DESC`,
      [req.user.id]
    );
    const today = (await pool.query("SELECT to_char(NOW(), 'YYYY-MM-DD') AS today")).rows[0].today;
    const streaks = calcStreaks(daysResult.rows.map((r) => r.day), today);

    // o recorde só sobe: fica guardado o maior valor de sempre
    const { saved_best, ...rest } = user.rows[0];
    const best = Math.max(saved_best, streaks.best_streak);
    if (best > saved_best) {
      await pool.query('UPDATE users SET best_streak = $1 WHERE id = $2', [best, req.user.id]);
    }

    res.json({
      ...rest,
      xp_per_level: XP_PER_LEVEL,
      max_hp: MAX_HP,
      ...streaks,
      best_streak: best,
      settled,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erro ao buscar estatísticas' });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor a correr em http://localhost:${PORT}`);
});