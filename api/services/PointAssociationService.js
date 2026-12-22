const CaveLifecycleService = require('./CaveLifecycleService');
const { isNetwork, isShownAsEntrance } = require('../utils/caveDisplayTarget');
const isValidId = require('../utils/isValidId');

const on = (q, db) => (db ? q.usingConnection(db) : q);

// Only public names are needed. Never load coordinates or descriptions here.
const byCave = async (ids, db = null) => {
  const keys = [...new Set(ids.filter(Boolean))];
  if (!keys.length) return new Map();
  const caves = await on(
    TCave.find({
      where: { id: keys, isDeleted: false, redirectTo: null },
      select: ['id'],
    }),
    db
  );
  const members = new Map(caves.map((c) => [c.id, []]));
  if (!members.size) return new Map();
  const entrances = await on(
    TEntrance.find({
      where: { cave: [...members.keys()], isDeleted: false, redirectTo: null },
      select: ['id', 'cave'],
    }),
    db
  );
  for (const e of entrances) members.get(e.cave).push(e.id);
  const singles = [];
  const networks = [];
  for (const [id, list] of members) {
    if (isShownAsEntrance(list.length)) singles.push(list[0]);
    if (isNetwork(list.length)) networks.push(id);
  }
  const result = new Map();
  if (!singles.length && !networks.length) return result;
  const names = await on(
    TName.find({
      where: {
        isDeleted: false,
        or: [{ entrance: singles }, { cave: networks }],
      },
      select: ['id', 'entrance', 'cave', 'name', 'isMain'],
    }).sort([{ isMain: 'DESC' }, { id: 'ASC' }]),
    db
  );
  const entryNames = new Map();
  const networkNames = new Map();
  for (const row of names) {
    if (row.entrance && !entryNames.has(row.entrance))
      entryNames.set(row.entrance, row.name);
    if (row.cave && !networkNames.has(row.cave))
      networkNames.set(row.cave, row.name);
  }
  for (const [caveId, list] of members) {
    if (isShownAsEntrance(list.length)) {
      const [id] = list;
      result.set(caveId, {
        type: 'entrance',
        id,
        name: entryNames.get(id) ?? null,
      });
    } else if (isNetwork(list.length)) {
      result.set(caveId, {
        type: 'network',
        id: caveId,
        name: networkNames.get(caveId) ?? null,
      });
    }
  }
  return result;
};

const attach = async (points) => {
  const rows = points.filter(Boolean);
  const targets = await byCave(rows.map((p) => p.cave));
  for (const point of rows) {
    Object.assign(point, { association: targets.get(point.cave) ?? null });
  }
  return points;
};

// Both search and writes use the same type check. Re-read the membership
// after taking the cave lock so an entrance move cannot change the target.
const resolve = async (params, db = null) => {
  const { entranceId, networkId, onlyIfDetached } = params;
  if (params.caveId !== undefined)
    return { error: 'Use entranceId or networkId instead of caveId.' };
  if (onlyIfDetached !== undefined && typeof onlyIfDetached !== 'boolean')
    return { error: 'onlyIfDetached must be a boolean.' };
  if (entranceId != null && networkId != null)
    return { error: 'Choose either an entrance or a network.' };
  if (entranceId == null && networkId == null) {
    if (onlyIfDetached)
      return { error: 'A conditional attachment requires a target.' };
    return {
      caveId: entranceId === null || networkId === null ? null : undefined,
    };
  }
  const id = entranceId ?? networkId;
  if (!isValidId(id)) return { error: 'Invalid association id.' };
  let caveId = networkId;
  if (entranceId != null) {
    const entry = await on(
      TEntrance.findOne({ id, isDeleted: false, redirectTo: null }),
      db
    );
    caveId = entry?.cave;
  }
  if (
    !caveId ||
    (db && !(await CaveLifecycleService.lockCaveForScientificWrite(caveId, db)))
  )
    return { error: 'Unknown association.' };
  const target = (await byCave([caveId], db)).get(caveId);
  const expectedType = entranceId != null ? 'entrance' : 'network';
  if (target?.type !== expectedType || target.id !== id)
    return { error: 'The selected entrance or network is no longer eligible.' };
  return { caveId };
};

module.exports = { byCave, attach, resolve };
