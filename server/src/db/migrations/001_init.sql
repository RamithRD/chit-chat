create table users (
  id            bigint generated always as identity primary key,
  -- Stored lowercase so "Ramith" and "ramith" can't both register.
  username      text not null unique
    check (username = lower(username) and username ~ '^[a-z0-9_]{3,20}$'),
  password_hash text not null,
  created_at    timestamptz not null default now()
);

create table sessions (
  token_hash text primary key,
  user_id    bigint not null references users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table messages (
  id                bigint generated always as identity primary key,
  sender_id         bigint not null references users (id),
  recipient_id      bigint not null references users (id),
  -- The two user ids of the chat, smaller first, computed by the database.
  -- A and B have one chat whoever sent the message, so one index covers it.
  lower_user_id     bigint generated always as (least(sender_id, recipient_id)) stored,
  higher_user_id    bigint generated always as (greatest(sender_id, recipient_id)) stored,
  client_message_id uuid not null,
  content           text not null check (char_length(content) between 1 and 4000),
  created_at        timestamptz not null default now(),
  delivered_at      timestamptz,
  read_at           timestamptz,

  check (sender_id <> recipient_id),
  -- A message can't be read without being delivered.
  check (read_at is null or delivered_at is not null),
  -- A resend of the same message hits this and is not saved twice.
  unique (sender_id, client_message_id)
);

-- Loading one chat's history, newest page first.
create index messages_chat_idx on messages (lower_user_id, higher_user_id, id);
-- Catch-up after a reconnect, and marking messages delivered or read.
create index messages_recipient_idx on messages (recipient_id, id);
create index messages_sender_idx on messages (sender_id, id);
