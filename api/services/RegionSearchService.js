const SEARCH_SQL = `
  WITH matches AS (
    SELECT 'country' AS type, iso::text AS iso, native_name AS name,
           (LOWER(iso) = LOWER($2) OR LOWER(native_name) = LOWER($2)
             OR iso::text = ANY($4::text[])) IS TRUE AS is_exact
    FROM t_country
    WHERE native_name ILIKE $1 OR iso ILIKE $1 OR iso::text = ANY($3::text[])

    UNION ALL

    SELECT 'region' AS type, iso, name,
           LOWER(iso) = LOWER($2) OR LOWER(name) = LOWER($2) AS is_exact
    FROM t_iso3166_2
    WHERE name ILIKE $1 OR iso ILIKE $1
  ), page AS (
    SELECT * FROM matches
    ORDER BY is_exact DESC, type, iso
    LIMIT $5 OFFSET $6
  )
  SELECT COALESCE(
           json_agg(json_build_object('type', type, 'iso', iso, 'name', name)
                    ORDER BY is_exact DESC, type, iso), '[]'::json
         ) AS results,
         (SELECT COUNT(*)::int FROM matches) AS "totalCount"
  FROM page
`;

let englishCountryNames = new Map();

module.exports = {
  loadCountryNames(countryCodes) {
    const displayNames = new Intl.DisplayNames(['en'], {
      type: 'region',
      fallback: 'none',
    });
    const names = new Map();
    for (const iso of countryCodes) {
      const code = iso.toUpperCase();
      // Avoid indexing a successor's name under a historical ISO code.
      if (
        /^[A-Z]{2}$/.test(code) &&
        new Intl.Locale(`und-${code}`).region === code
      ) {
        const name = displayNames.of(code);
        if (name) names.set(iso, name.toLowerCase());
      }
    }
    englishCountryNames = names;
    sails.log.info(
      `RegionSearchService: loaded ${names.size} English country search names`
    );
  },

  async search(query, { limit, offset }) {
    const term = query.replace(/[_%]/g, '').trim();
    if (!term) return { results: [], totalCount: 0, totalPages: 0 };

    const lowerTerm = term.toLowerCase();
    const matchingCodes = [];
    const exactCodes = [];
    for (const [iso, name] of englishCountryNames) {
      if (name.includes(lowerTerm)) matchingCodes.push(iso);
      if (name === lowerTerm) exactCodes.push(iso);
    }

    const pattern = `%${term.replace(/\\/g, '\\\\')}%`;
    const { rows } = await CommonService.query(SEARCH_SQL, [
      pattern,
      term,
      matchingCodes,
      exactCodes,
      limit,
      offset,
    ]);
    const { results, totalCount } = rows[0];
    return { results, totalCount, totalPages: Math.ceil(totalCount / limit) };
  },
};
