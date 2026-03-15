/**
 * MCQ Tests Route - Integration Tests
 * Verifies response shape standardization: all endpoints wrap in { success, data, error }.
 * Uses supertest against a minimal Express app with mocked auth.
 */

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');

let mongoServer;
let MCQTest;
let app;

// Valid question fixture matching MCQTest schema
const validQuestion = () => ({
  questionText: 'What is 1+1?',
  questionType: 'single',
  options: [
    { id: 'a', text: 'One' },
    { id: 'b', text: 'Two' },
    { id: 'c', text: 'Three' },
  ],
  correctAnswers: ['b'],
  points: 1,
});

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  process.env.MONGODB_URI = uri;
  await mongoose.connect(uri);

  // Load models that populate() references
  MCQTest = require('../../../models/MCQTest');
  require('../../../models/User');
  require('../../../models/Device');
  try { require('../../../models/Lab'); } catch (_) { /* optional */ }

  // Mock the auth middleware to pass through
  jest.mock('../../../middleware/auth', () => ({
    protect: (req, _res, next) => {
      req.user = { _id: new (require('mongoose').Types.ObjectId)(), username: 'testadmin', role: 'admin' };
      next();
    },
    restrictTo: () => (_req, _res, next) => next(),
    optionalAuth: (req, _res, next) => {
      req.user = { _id: new (require('mongoose').Types.ObjectId)(), username: 'testadmin', role: 'admin' };
      next();
    },
  }));

  const mcqRouter = require('../../../routes/mcqTests');
  app = express();
  app.use(express.json());
  app.use('/api/mcq-tests', mcqRouter);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

afterEach(async () => {
  await MCQTest.deleteMany({});
});

describe('MCQ Tests Route - Response Shape', () => {
  test('GET / returns { success: true, data: { tests, pagination } }', async () => {
    await MCQTest.create({
      title: 'Sample Test',
      questions: [validQuestion()],
      duration: 30,
      status: 'draft',
      createdBy: new mongoose.Types.ObjectId(),
    });

    const res = await request(app).get('/api/mcq-tests').expect(200);

    expect(res.body).toHaveProperty('success', true);
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toHaveProperty('tests');
    expect(res.body.data).toHaveProperty('pagination');
    expect(Array.isArray(res.body.data.tests)).toBe(true);
    expect(res.body.data.tests).toHaveLength(1);
    expect(res.body.data.pagination).toHaveProperty('total', 1);
  });

  test('GET /:id returns { success: true, data: { test } }', async () => {
    const created = await MCQTest.create({
      title: 'Detail Test',
      questions: [validQuestion()],
      duration: 60,
      status: 'draft',
      createdBy: new mongoose.Types.ObjectId(),
    });

    const res = await request(app).get(`/api/mcq-tests/${created._id}`).expect(200);

    expect(res.body).toHaveProperty('success', true);
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toHaveProperty('test');
    expect(res.body.data.test.title).toBe('Detail Test');
  });

  test('GET /:id returns 404 with { success: false } for missing test', async () => {
    const res = await request(app)
      .get(`/api/mcq-tests/${new mongoose.Types.ObjectId()}`)
      .expect(404);

    expect(res.body).toHaveProperty('success', false);
    expect(res.body).toHaveProperty('error');
  });

  test('POST / creates test and returns 201 with { success: true, data: { test } }', async () => {
    const res = await request(app)
      .post('/api/mcq-tests')
      .send({
        title: 'New Test',
        questions: [validQuestion()],
        duration: 30,
      })
      .expect(201);

    expect(res.body).toHaveProperty('success', true);
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toHaveProperty('test');
    expect(res.body.data.test.title).toBe('New Test');
  });

  test('DELETE /:id returns { success: true, data: { message } }', async () => {
    const created = await MCQTest.create({
      title: 'To Delete',
      questions: [validQuestion()],
      duration: 10,
      status: 'draft',
      createdBy: new mongoose.Types.ObjectId(),
    });

    const res = await request(app)
      .delete(`/api/mcq-tests/${created._id}`)
      .expect(200);

    expect(res.body).toHaveProperty('success', true);
    expect(res.body.data).toBeTruthy();

    // Verify deleted from DB
    const found = await MCQTest.findById(created._id);
    expect(found).toBeNull();
  });

  test('Error responses have { success: false, error: string }', async () => {
    const res = await request(app)
      .get('/api/mcq-tests/invalid-id')
      .expect(500);

    expect(res.body).toHaveProperty('success', false);
    expect(res.body).toHaveProperty('error');
  });
});

describe('MCQ Tests Route - Publish', () => {
  test('POST /:id/publish returns { success: true, data: { test } } with status "published"', async () => {
    const created = await MCQTest.create({
      title: 'To Publish',
      questions: [validQuestion()],
      duration: 30,
      status: 'draft',
      createdBy: new mongoose.Types.ObjectId(),
    });

    const res = await request(app)
      .post(`/api/mcq-tests/${created._id}/publish`)
      .expect(200);

    expect(res.body).toHaveProperty('success', true);
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toHaveProperty('test');
    expect(res.body.data.test.status).toBe('published');
  });
});

describe('MCQ Tests Route - Update', () => {
  test('PUT /:id returns { success: true, data: { test } } with updated fields', async () => {
    const created = await MCQTest.create({
      title: 'Original',
      questions: [validQuestion()],
      duration: 30,
      status: 'draft',
      createdBy: new mongoose.Types.ObjectId(),
    });

    const res = await request(app)
      .put(`/api/mcq-tests/${created._id}`)
      .send({ title: 'Updated Title', duration: 45 })
      .expect(200);

    expect(res.body).toHaveProperty('success', true);
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toHaveProperty('test');
    expect(res.body.data.test.title).toBe('Updated Title');
  });
});
