const { Router } = require('express');
const { writeFileSync, mkdirSync, existsSync } = require('fs');
const path = require('path');
const { adminAuth } = require('../middleware/adminAuth.js');
const { getPending, getPublished, addPending, approvePost, rejectPost } = require('../services/blogStore.js');
const { generateArticleHTML } = require('../services/blogTemplate.js');

const router = Router();
const BLOG_DIR = path.join(__dirname, '../../frontend/blog');

router.get('/posts', function (req, res) {
  const posts = getPublished().map(function (p) {
    return { id: p.id, title: p.title, slug: p.slug, category: p.category, authorName: p.authorName, excerpt: p.excerpt, readTime: p.readTime, publishedAt: p.publishedAt };
  });
  res.json(posts);
});

router.post('/submit', function (req, res) {
  const { title, category, authorName, authorEmail, content, excerpt } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: 'title is required' });
  if (!authorName || !authorName.trim()) return res.status(400).json({ error: 'authorName is required' });
  if (!authorEmail || !authorEmail.trim()) return res.status(400).json({ error: 'authorEmail is required' });
  if (!content || !content.trim() || content.trim().length < 200) return res.status(400).json({ error: 'content must be at least 200 characters' });
  if (title.length > 200) return res.status(400).json({ error: 'title too long' });
  const post = addPending({ title: title, category: category || 'Wellness', authorName: authorName, authorEmail: authorEmail, content: content, excerpt: excerpt });
  res.json({ success: true, id: post.id, message: 'Submission received — our team will review it within 2-3 business days.' });
});

router.get('/pending', adminAuth, function (req, res) {
  res.json(getPublished().concat(getPending().map(function (p) { return Object.assign({}, p, { status: 'pending' }); })));
});

router.post('/approve/:id', adminAuth, function (req, res) {
  const post = approvePost(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found in pending queue' });

  try {
    if (!existsSync(BLOG_DIR)) mkdirSync(BLOG_DIR, { recursive: true });
    const html = generateArticleHTML(post);
    writeFileSync(path.join(BLOG_DIR, post.slug + '.html'), html);
  } catch (e) {
    console.error('Failed to write article HTML:', e.message);
  }

  res.json({ success: true, post: post, slug: post.slug });
});

router.post('/reject/:id', adminAuth, function (req, res) {
  const post = rejectPost(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  res.json({ success: true, post: post });
});

module.exports = router;
