const bind = (params = []) => params.map((value) => (
  value === undefined ? null : typeof value === 'boolean' ? Number(value) : value
));

export function sqliteDriver(db) {
  const cache = new Map();
  const prepare = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  const connection = {
    query: (sql, params) => prepare(sql).all(...bind(params)),
    execute: (sql, params) => prepare(sql).run(...bind(params)).changes,
  };
  let tail = Promise.resolve();
  const queue = (action) => {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  };

  return {
    query: (sql, params) => queue(() => connection.query(sql, params)),
    execute: (sql, params) => queue(() => connection.execute(sql, params)),
    transaction: (mode, action) => queue(async () => {
      db.exec(mode === 'read' ? 'BEGIN' : 'BEGIN IMMEDIATE');
      try {
        const result = await action(connection);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }),
  };
}

// The shared repository only supplies application-owned SQL. Its values remain bound parameters.
const expenseTables = /\b(FROM|INTO|JOIN|UPDATE) (entries|alerts|recurring|loans|loan_payments|settings)\b/gi;
function postgresQuery(sql) {
  let index = 0;
  return sql.replace(expenseTables, '$1 expense_private.$2').replace(/\?/g, () => `$${++index}`);
}

function postgresConnection(client) {
  const query = (sql, params) => client.unsafe(postgresQuery(sql), bind(params));
  return { query, execute: async (sql, params) => (await query(sql, params)).count };
}

export function postgresDriver(client) {
  return {
    ...postgresConnection(client),
    transaction(mode, action) {
      if (!client.begin) return client.savepoint((tx) => action(postgresConnection(tx)));
      const options = mode === 'read' ? 'isolation level repeatable read read only' : 'read write';
      return client.begin(options, async (tx) => {
        if (mode === 'restore') {
          await tx.unsafe(`LOCK TABLE expense_private.entries, expense_private.alerts, expense_private.recurring,
            expense_private.loans, expense_private.loan_payments, expense_private.settings IN SHARE ROW EXCLUSIVE MODE`);
        }
        return action(postgresConnection(tx));
      });
    },
  };
}
