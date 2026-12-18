import 'dotenv/config';
import createError from 'http-errors';
import express from 'express';
import path from 'path';
import cookieParser from 'cookie-parser';
import logger from 'morgan';
import indexRouter from './routes/index.js';
import cron from 'node-cron';
import { fileURLToPath } from 'url';
import {
  updateMonthlyExpensesWithSubscriptions,
  updateMonthlyExpensesWithYearlySubscriptions,
  updateMonthlyExpensesWithAllowances,
  updateMonthlyExpensesWithTaxes,
  updateMonthlyExpensesWithInsurance,
  updateMonthlyExpensesWithYearlyInsurance,
  createWeeklyReview,
} from './utils/notion_helper.js';
import { syncExpensesToSheet } from './utils/sheets_sync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// view engine setup
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'pug');

app.use(logger('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/', indexRouter);

cron.schedule(
  '0 0 1 * *',
  async () => {
    console.log('[CRON] Adding subscriptions, allowances, taxes & insurance to monthly expenses');
    const results = await Promise.allSettled([
      updateMonthlyExpensesWithSubscriptions(),
      updateMonthlyExpensesWithYearlySubscriptions(),
      updateMonthlyExpensesWithAllowances(),
      updateMonthlyExpensesWithTaxes(),
      updateMonthlyExpensesWithInsurance(),
      updateMonthlyExpensesWithYearlyInsurance(),
    ]);
    for (const [i, r] of results.entries()) {
      const label = ['Subscriptions','YearlySubs','Allowances','Taxes','Insurance','YearlyInsurance'][i];
      if (r.status === 'rejected') {
        console.error(`[CRON] ${label} failed:`, r.reason?.message ?? r.reason);
      } else {
        console.log(`[CRON] ${label} OK`);
      }
    }
  },
  {
    timezone: 'Asia/Singapore',
  },
);

cron.schedule(
  '30 0 1 * *',
  () => {
    console.log('[CRON] Syncing previous month expenses to Google Sheet');
    syncExpensesToSheet().catch((err) =>
      console.error('[CRON] Sheet sync failed:', err.message),
    );
  },
  {
    timezone: 'Asia/Singapore',
  },
);

cron.schedule(
  '0 1 * * 6',
  () => {
    console.log('[CRON] Creating weekly review page');
    createWeeklyReview();
  },
  {
    timezone: 'Asia/Singapore',
  },
);


// Manual sync trigger: GET /sync-expenses?year=2026&month=8
app.get('/sync-expenses', async (req, res) => {
  try {
    const year = req.query.year ? parseInt(req.query.year, 10) : null;
    const month = req.query.month ? parseInt(req.query.month, 10) : null;
    const result = await syncExpensesToSheet(year, month);
    res.json(result);
  } catch (err) {
    console.error('[SYNC-ENDPOINT] Failed:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// catch 404 and forward to error handler
app.use(function(req, res, next) {
  next(createError(404));
});

// error handler
app.use(function(err, req, res, next) {
  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'development' ? err : {};

  // render the error page
  res.status(err.status || 500);
  res.render('error');
});

export default app;
