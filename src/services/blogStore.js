const { readFileSync, writeFileSync, existsSync, mkdirSync } = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const DATA_DIR = path.join(__dirname, '../../data');
const PENDING_FILE = path.join(DATA_DIR, 'blog-pending.json');
const PUBLISHED_FILE = path.join(DATA_DIR, 'blog-published.json');

function read(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return []; }
}
function write(file, data) {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}

function getPending() { return read(PENDING_FILE); }
function getPublished() { return read(PUBLISHED_FILE); }

function addPending({ title, category, authorName, authorEmail, content, excerpt }) {
  const pending = read(PENDING_FILE);
  const id = randomUUID();
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const post = {
    id: id,
    title: title.trim(),
    slug: slug + '-' + id.slice(0, 6),
    category: category.trim(),
    authorName: authorName.trim(),
    authorEmail: authorEmail.trim().toLowerCase(),
    content: content.trim(),
    excerpt: (excerpt && excerpt.trim()) || content.trim().slice(0, 180) + '...',
    readTime: Math.max(1, Math.ceil(content.trim().split(/\s+/).length / 200)) + ' min read',
    submittedAt: new Date().toISOString(),
  };
  pending.push(post);
  write(PENDING_FILE, pending);
  return post;
}

function approvePost(id) {
  const pending = read(PENDING_FILE);
  const idx = pending.findIndex(function (p) { return p.id === id; });
  if (idx === -1) return null;
  const post = pending.splice(idx, 1)[0];
  write(PENDING_FILE, pending);
  const published = read(PUBLISHED_FILE);
  const final = Object.assign({}, post, { publishedAt: new Date().toISOString(), status: 'published' });
  published.unshift(final);
  write(PUBLISHED_FILE, published);
  return final;
}

function rejectPost(id) {
  const pending = read(PENDING_FILE);
  const idx = pending.findIndex(function (p) { return p.id === id; });
  if (idx === -1) return null;
  const post = pending.splice(idx, 1)[0];
  write(PENDING_FILE, pending);
  return post;
}

module.exports = { getPending, getPublished, addPending, approvePost, rejectPost };
