import { Client } from '@notionhq/client';
import {
  getSubscriptionDateForThisMonth,
  getSubscriptionDateForThisYear,
} from './general_helper.js';
import { getMonth, getISOWeek, getISOWeekYear } from 'date-fns';

const notion = new Client({
  auth: process.env.NOTION_TOKEN,
});

const SUBSCRIPTIONS_DATASOURCE_ID = '298646e6-5266-80ce-9e1e-000bdcd5beb7';
const ALLOWANCES_DATASOURCE_ID = 'ff6a6a8e-c4c1-4185-acd9-a1037d0665dc';
const TAXES_DATASOURCE_ID = 'df1c23e7-8b7b-4e19-8c0f-d694b2cc9054';
const INSURANCE_DATASOURCE_ID = '277646e6-5266-8069-8c40-000ba36ddb1f';
const EXPENSES_DATASOURCE_ID = '298646e6-5266-80b2-9486-000b83774804';
const WEEKLY_REVIEW_DATASOURCE_ID = '29144777-74cf-4496-aae0-de1c94eaa3f8';
const TIME_TRACKER_DATASOURCE_ID = '315646e6-5266-8041-a54c-000bdf8d313e';

export const getSubscriptions = async (frequency) => {
  const { results } = await notion.dataSources.query({
    data_source_id: SUBSCRIPTIONS_DATASOURCE_ID,
    filter: {
      property: 'Recurring',
      select: {
        equals: frequency,
      },
    },
  });

  return results;
};

export const createNewExpense = async (newExpense) => {
  try {
    const response = await notion.pages.create({
      parent: {
        data_source_id: EXPENSES_DATASOURCE_ID,
      },
      properties: {
        Description: {
          title: [
            {
              text: {
                content: newExpense.description,
              },
            },
          ],
        },
        Amount: {
          number: newExpense.amount,
        },
        'Override Date': {
          date: {
            start: newExpense.overrideDate,
          },
        },
        Category: {
          select: {
            name: newExpense.category,
          },
        },
      },
    });
    return response;
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const updateMonthlyExpensesWithSubscriptions = async () => {
  try {
    const subscriptions = await getSubscriptions('Monthly');

    for (const subscription of subscriptions) {
      const subscriptionProperties = subscription.properties;

      const subscriptionDate = getSubscriptionDateForThisMonth(
        subscriptionProperties['Start Date'].date.start,
      );

      const name = subscriptionProperties['Name'].title[0].plain_text;
      const newExpense = {
        description: name,
        amount: subscriptionProperties['Amount'].number,
        overrideDate: subscriptionDate,
        category: 'Subscription',
      };

      await createNewExpense(newExpense);
    }
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const getAllowances = async (frequency) => {
  const { results } = await notion.dataSources.query({
    data_source_id: ALLOWANCES_DATASOURCE_ID,
    filter: {
      property: 'Frequency',
      select: {
        equals: frequency,
      },
    },
  });

  return results;
};

export const updateMonthlyExpensesWithAllowances = async () => {
  try {
    const allowances = await getAllowances('Monthly');

    for (const allowance of allowances) {
      const allowanceProperties = allowance.properties;

      const allowanceDate = getSubscriptionDateForThisMonth(
        allowanceProperties['Start Date'].date.start,
      );

      const name = allowanceProperties['Name'].title[0].plain_text;
      const category = allowanceProperties['Category']?.select?.name || 'Parents';
      const newExpense = {
        description: name,
        amount: allowanceProperties['Amount'].number,
        overrideDate: allowanceDate,
        category,
      };

      await createNewExpense(newExpense);
    }
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const getTaxes = async (frequency) => {
  const { results } = await notion.dataSources.query({
    data_source_id: TAXES_DATASOURCE_ID,
    filter: {
      property: 'Frequency',
      select: {
        equals: frequency,
      },
    },
  });

  return results;
};

// Helper: list months between two dates inclusive, as 'YYYY-MM' strings
const listMonths = (startISO, endISO) => {
  const months = [];
  const start = new Date(startISO);
  const end = new Date(endISO);
  const cur = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(end.getFullYear(), end.getMonth(), 1);
  while (cur <= last) {
    months.push(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`);
    cur.setMonth(cur.getMonth() + 1);
  }
  return months;
};

// Check if an expense with this description already exists in the target month
const expenseExistsForMonth = async (description, yearMonth) => {
  const [y, m] = yearMonth.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const { results } = await notion.dataSources.query({
    data_source_id: EXPENSES_DATASOURCE_ID,
    filter: {
      and: [
        { property: 'Description', title: { equals: description } },
        {
          property: 'Date of Expense',
          date: { on_or_after: `${yearMonth}-01` },
        },
        {
          property: 'Date of Expense',
          date: { before: `${next}-01` },
        },
      ],
    },
    page_size: 5,
  });
  return results.length > 0;
};

// Book monthly tax installments. For each active tax (Frequency=Monthly) whose
// period has started, create an expense for every month in [start, today] that
// doesn't already have one (idempotent backfill), at Monthly Amount each month.
export const updateMonthlyExpensesWithTaxes = async () => {
  try {
    const taxes = await getTaxes('Monthly');

    const today = new Date();
    const todayYM = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;

    for (const tax of taxes) {
      const p = tax.properties;
      const name = p['Name'].title[0].plain_text;
      const monthlyAmount = p['Monthly Amount'].number;
      const startISO = p['Start Date'].date?.start;
      const endISO = p['End Date'].date?.start;
      const category = p['Category']?.select?.name || 'Tax';

      if (!startISO || !endISO || !monthlyAmount) {
        console.error(`[TAXES] Missing fields for ${name}, skipping`);
        continue;
      }

      const months = listMonths(startISO, endISO);

      // Only book months up to and including the current month
      for (const ym of months) {
        if (ym > todayYM) break;
        const exists = await expenseExistsForMonth(name, ym);
        if (exists) continue;
        await createNewExpense({
          description: name,
          amount: monthlyAmount,
          overrideDate: `${ym}-01`,
          category,
        });
        console.log(`[TAXES] Booked ${name} ${monthlyAmount} for ${ym}`);
      }
    }
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const getWeeklyReviewTemplates = async () => {
  const { templates } = await notion.dataSources.listTemplates({
    data_source_id: WEEKLY_REVIEW_DATASOURCE_ID,
  });
  return templates;
};

export const createWeeklyReview = async () => {
  try {
    const today = new Date(); // Saturday when cron fires

    const sunday = new Date(today);
    sunday.setDate(today.getDate() - 6);

    const weekNumber = getISOWeek(today);
    const year = getISOWeekYear(today);
    const pageName = `${year} W${weekNumber}`;

    const formatDate = (date) => date.toISOString().split('T')[0];

    // Query time tracker entries for Mon–Fri of the past week
    const pastMonday = new Date(today);
    pastMonday.setDate(today.getDate() - 5);
    const pastFriday = new Date(today);
    pastFriday.setDate(today.getDate() - 1);

    const { results: timeEntries } = await notion.dataSources.query({
      data_source_id: TIME_TRACKER_DATASOURCE_ID,
      filter: {
        and: [
          {
            property: 'Date',
            date: { on_or_after: formatDate(pastMonday) },
          },
          {
            property: 'Date',
            date: { on_or_before: formatDate(pastFriday) },
          },
        ],
      },
    });

    const totals = { Work: 0, 'Jobless Club': 0, Studying: 0 };
    for (const entry of timeEntries) {
      const project = entry.properties['Project']?.select?.name;
      const duration = entry.properties['Duration']?.number ?? 0;
      if (project && totals[project] !== undefined) {
        totals[project] += duration;
      }
    }

    const averages = {};
    for (const project of Object.keys(totals)) {
      averages[project] = (totals[project] / 5).toFixed(1);
    }

    const response = await notion.pages.create({
      parent: {
        data_source_id: WEEKLY_REVIEW_DATASOURCE_ID,
      },
      template: {
        type: 'template_id',
        template_id: 'ce139fcd-ec7f-45e1-923d-8e161c6c63a9',
      },
      properties: {
        Week: {
          title: [
            {
              text: {
                content: pageName,
              },
            },
          ],
        },
        Date: {
          date: {
            start: formatDate(sunday),
            end: formatDate(today),
          },
        },
      },
    });

    await notion.blocks.children.append({
      block_id: response.id,
      children: [
        {
          paragraph: {
            rich_text: [
              { text: { content: `Work: ${averages['Work']} hrs/day avg` } },
            ],
          },
        },
        {
          paragraph: {
            rich_text: [
              {
                text: {
                  content: `Jobless Club: ${averages['Jobless Club']} hrs/day avg`,
                },
              },
            ],
          },
        },
        {
          paragraph: {
            rich_text: [
              {
                text: {
                  content: `Studying: ${averages['Studying']} hrs/day avg`,
                },
              },
            ],
          },
        },
      ],
    });

    return response;
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const createDailyTimeTrackerPages = async () => {
  const pages = [
    { title: 'constructor', project: 'Work' },
    { title: 'jobless club', project: 'Jobless Club' },
    { title: 'studying', project: 'Studying' },
  ];

  // Adding 8 hours for UTC+8
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000)
    .toISOString()
    .split('T')[0];
  try {
    for (const page of pages) {
      await notion.pages.create({
        parent: {
          data_source_id: TIME_TRACKER_DATASOURCE_ID,
        },
        properties: {
          Name: {
            title: [
              {
                text: {
                  content: page.title,
                },
              },
            ],
          },
          Project: {
            select: {
              name: page.project,
            },
          },
          Date: {
            date: {
              start: today,
            },
          },
          Duration: {
            number: 0,
          },
        },
      });
    }
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const updateMonthlyExpensesWithYearlySubscriptions = async () => {
  try {
    const subscriptions = await getSubscriptions('Yearly');

    for (const subscription of subscriptions) {
      const subscriptionProperties = subscription.properties;
      const subscriptionPropertyDate =
        subscriptionProperties['Start Date'].date.start;
      const beenOneYear =
        getMonth(new Date()) === getMonth(new Date(subscriptionPropertyDate));

      if (!beenOneYear) {
        continue;
      }

      const subscriptionDate = getSubscriptionDateForThisYear(
        subscriptionPropertyDate,
      );

      const newExpense = {
        description: subscriptionProperties['Name'].title[0].plain_text,
        amount: subscriptionProperties['Amount'].number,
        overrideDate: subscriptionDate,
        category: 'Subscription',
      };

      await createNewExpense(newExpense);
    }
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const getInsurancePolicies = async (frequency) => {
  const { results } = await notion.dataSources.query({
    data_source_id: INSURANCE_DATASOURCE_ID,
    filter: {
      and: [
        {
          or: [
            {
              property: 'Payment',
              select: {
                equals: 'GIRO DBS',
              },
            },
            {
              property: 'Payment',
              select: {
                equals: 'GIRO SC',
              },
            },
          ],
        },
        {
          property: 'Frequency',
          select: {
            equals: frequency,
          },
        },
      ],
    },
  });

  return results;
};

export const updateMonthlyExpensesWithInsurance = async () => {
  try {
    const policies = await getInsurancePolicies('Monthly');

    for (const policy of policies) {
      const policyProperties = policy.properties;
      const startDate = policyProperties['Start Date'].date.start;
      const today = new Date();

      // Don't book before the policy's start date (e.g. starts next month)
      const startMonthStart = new Date(startDate);
      startMonthStart.setDate(1);
      startMonthStart.setHours(0, 0, 0, 0);
      const thisMonthStart = new Date(today.getFullYear(), today.getMonth(), 1);
      if (thisMonthStart < startMonthStart) {
        continue;
      }

      // Premiums are yearly figures; monthly-paid plans are split across 12 months
      const yearlyPremium = policyProperties['Premium ($)'].number;
      const monthlyAmount = Math.round((yearlyPremium / 12) * 100) / 100;

      const newExpense = {
        description: `${policyProperties['Name'].title[0].plain_text} (${policyProperties['Company'].select.name})`,
        amount: monthlyAmount,
        overrideDate: getSubscriptionDateForThisMonth(startDate),
        category: 'Insurance',
      };

      await createNewExpense(newExpense);
    }
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};

export const updateMonthlyExpensesWithYearlyInsurance = async () => {
  try {
    const policies = await getInsurancePolicies('Yearly');

    for (const policy of policies) {
      const policyProperties = policy.properties;
      const policyPropertyDate =
        policyProperties['Start Date'].date.start;
      const beenOneYear =
        getMonth(new Date()) === getMonth(new Date(policyPropertyDate));

      if (!beenOneYear) {
        continue;
      }

      const newExpense = {
        description: `${policyProperties['Name'].title[0].plain_text} (${policyProperties['Company'].select.name})`,
        amount: policyProperties['Premium ($)'].number,
        overrideDate: getSubscriptionDateForThisYear(policyPropertyDate),
        category: 'Insurance',
      };

      await createNewExpense(newExpense);
    }
  } catch (error) {
    console.error('An error occurred:', error.message);
  }
};
