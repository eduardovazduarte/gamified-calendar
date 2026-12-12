CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255),
  hp INTEGER NOT NULL DEFAULT 100,
  hp_checked_on DATE NOT NULL DEFAULT CURRENT_DATE,
  best_streak INTEGER NOT NULL DEFAULT 0,
  xp INTEGER DEFAULT 0,
  level INTEGER DEFAULT 1,
  categories_seeded BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE calendars (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  owner_id INTEGER REFERENCES users(id),
  color VARCHAR(7) DEFAULT '#4f46e5',
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE events (
  id SERIAL PRIMARY KEY,
  calendar_id INTEGER REFERENCES calendars(id),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  start_time TIMESTAMP NOT NULL,
  end_time TIMESTAMP NOT NULL,
  rrule TEXT,
  exdates TEXT[] DEFAULT '{}',
  type VARCHAR(10) NOT NULL DEFAULT 'event' CHECK (type IN ('event', 'task')),
  all_day BOOLEAN NOT NULL DEFAULT false,
  is_optional BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP DEFAULT NOW()
);


CREATE TABLE event_completions (
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  occurrence TEXT NOT NULL,
  completed_at TIMESTAMP DEFAULT NOW(),
  UNIQUE (event_id, occurrence)
);

CREATE TABLE categories (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name VARCHAR(100) NOT NULL,
  icon VARCHAR(16) NOT NULL DEFAULT '⭐',
  created_at TIMESTAMP DEFAULT NOW()
);