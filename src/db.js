const mongoose = require('mongoose');
const env = require('./config/env');

mongoose.set('strictQuery', true);

let connectionPromise = null;

function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

async function connectDB() {
  if (isDbConnected()) return mongoose.connection;
  if (!env.mongoUri) throw new Error('MONGODB_URI is not configured');

  if (!connectionPromise) {
    connectionPromise = mongoose
      .connect(env.mongoUri, {
        dbName: env.dbName,
        serverSelectionTimeoutMS: 15000,
        maxPoolSize: 10,
        autoIndex: true,
      })
      .then(() => mongoose.connection)
      .catch((error) => {
        connectionPromise = null;
        throw error;
      });
  }
  return connectionPromise;
}

async function ensureDb(req, res, next) {
  try {
    await connectDB();
    next();
  } catch (error) {
    next(error);
  }
}

async function closeDB() {
  connectionPromise = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

mongoose.connection.on('disconnected', () => {
  connectionPromise = null;
});

module.exports = {
  connectDB,
  ensureDb,
  closeDB,
  isDbConnected,
  mongoose,
};
