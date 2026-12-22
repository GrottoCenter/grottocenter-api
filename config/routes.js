/**
 * Route Mappings
 * (sails.config.routes)
 *
 * Your routes map URLs to views and controllers.
 *
 * If Sails receives a URL that doesn't match any of the routes below,
 * it will check for matching files (images, scripts, stylesheets, etc.)
 * in your assets directory.  e.g. `http://localhost:1337/images/foo.jpg`
 * might match an image file: `/assets/images/foo.jpg`
 *
 * Finally, if those don't match either, the default 404 handler is triggered.
 * See `api/responses/notFound.js` to adjust your app's 404 logic.
 *
 * Note: Sails doesn't ACTUALLY serve stuff from `assets`-- the default Gruntfile in Sails copies
 * flat files from `assets` to `.tmp/public`.  This allows you to do things like compile LESS or
 * CoffeeScript for the front-end.
 *
 * For more information on configuring custom routes, check out:
 * http://sailsjs.org/#/documentation/concepts/Routes/RouteTargetSyntax.html
 */

module.exports.routes = {
  //  ╦ ╦╔═╗╔╗ ╔═╗╔═╗╔═╗╔═╗╔═╗
  //  ║║║║╣ ╠╩╗╠═╝╠═╣║ ╦║╣ ╚═╗
  //  ╚╩╝╚═╝╚═╝╩  ╩ ╩╚═╝╚═╝╚═╝

  /** *************************************************************************
   *                                                                          *
   * Make the view located at `views/homepage.ejs` (or `views/homepage.jade`, *
   * etc. depending on your default view engine) your home page.              *
   *                                                                          *
   * (Alternatively, remove this and add an `index.html` file in your         *
   * `assets` directory)                                                      *
   *                                                                          *
   ************************************************************************** */

  /** *************************************************************************
   *                                                                          *
   * Custom routes here...                                                    *
   *                                                                          *
   *  If a request to a URL doesn't match any of the custom routes above, it  *
   * is matched against Sails route blueprints. See `config/blueprints.js`    *
   * for configuration options and examples.                                  *
   *                                                                          *
   ************************************************************************** */

  // CSRF
  'GET /csrfToken': {
    action: 'security/grant-csrf-token',
  },

  // Health check
  'GET /api/v1/health': 'v1/health/check',

  //  ╔═╗╔═╗╦  ╔═╗╔╗╔╔╦╗╔═╗╔═╗╦╔╗╔╔╦╗╔═╗
  //  ╠═╣╠═╝║  ║╣ ║║║ ║║╠═╝║ ║║║║║ ║ ╚═╗
  //  ╩ ╩╩  ╩  ╚═╝╝╚╝═╩╝╩  ╚═╝╩╝╚╝ ╩ ╚═╝

  // Crawl posture of the API host (#1763)
  'GET /robots.txt': 'robots/get',

  // Swagger (API doc)
  'GET /api/v1/swagger.yaml': 'v1/swagger/get-yaml',

  // Account
  'GET /api/v1/account': 'v1/account/find',
  'PATCH /api/v1/account': 'v1/account/update',
  'PATCH /api/v1/account/password': 'v1/account/change-password',
  'PUT /api/v1/account/avatar': 'v1/account/update-avatar',
  'DELETE /api/v1/account/avatar': 'v1/account/delete-avatar',
  'GET /api/v1/account/notifications': 'v1/account/get-notifications',
  'PATCH /api/v1/account/notifications': 'v1/account/update-notifications',
  'GET /api/v1/account/personal-markers': 'v1/account/list-personal-markers',
  'PUT /api/v1/account/personal-markers/:id': 'v1/account/put-personal-marker',
  'DELETE /api/v1/account/personal-markers/:id':
    'v1/account/delete-personal-marker',
  'POST /api/v1/forgotPassword': 'v1/account/forgot-password',

  // Auth
  'POST /api/v1/login': 'v1/auth/login',
  'POST /api/v1/signup': 'v1/auth/sign-up',
  'GET /api/v1/verify-email': 'v1/auth/verify-email',
  'POST /api/v1/resend-verification-email': 'v1/auth/resend-verification-email',

  // MFA
  'POST /api/v1/mfa/enroll': 'v1/mfa/enroll',
  'POST /api/v1/mfa/verify': 'v1/mfa/verify',
  'POST /api/v1/mfa/reset': 'v1/mfa/reset',

  // Caver
  'DELETE /api/v1/cavers/:caverId/groups/:groupId':
    'v1/caver/remove-from-group',
  'GET /api/v1/cavers/banned': 'v1/caver/get-banned',
  'GET /api/v1/cavers/invalid-mail': 'v1/caver/get-invalid-mail',
  'GET /api/v1/cavers/:id': 'v1/caver/find',
  'GET /api/v1/cavers/:caverId/documents': 'v1/document/find-by-caver-id',
  'GET /api/v1/cavers/:caverId/subscriptions': 'v1/caver/get-subscriptions',
  'GET /api/v1/cavers/count': 'v1/caver/count',
  'GET /api/v1/cavers/groups': 'v1/caver/get-groups',
  'GET /api/v1/cavers/admins': 'v1/caver/get-admins',
  'GET /api/v1/cavers/moderators': 'v1/caver/get-moderators',
  'GET /api/v1/cavers/authors/:page': 'v1/caver/get-authors',
  'GET /api/v1/cavers/contributors/:page': 'v1/caver/get-contributors',
  'GET /api/v1/cavers/users/:page': 'v1/caver/get-users',
  'GET /api/v1/cavers/users/count': 'v1/caver/users-count',
  'GET /api/v1/cavers/export/db': 'v1/caver/get-db-export',
  'POST /api/v1/cavers/': 'v1/caver/create',
  'POST /api/v1/cavers/:caverId/groups': 'v1/caver/set-groups',
  'PUT /api/v1/cavers/:caverId': 'v1/caver/update',

  'PUT /api/v1/cavers/:caverId/groups/:groupId': 'v1/caver/put-on-group',
  'PUT /api/v1/cavers/:caverId/organizations/:organizationId':
    'v1/caver/add-to-organization',
  'DELETE /api/v1/cavers/:caverId/organizations/:organizationId':
    'v1/caver/remove-from-organization',
  'POST /api/v1/cavers/:caverId/ban': 'v1/caver/ban',
  'POST /api/v1/cavers/:caverId/unban': 'v1/caver/unban',
  'DELETE /api/v1/cavers/:id': 'v1/caver/delete',

  // Messages
  'POST /api/v1/messages': 'v1/message/create',
  'GET /api/v1/messages/conversations': 'v1/message/list-conversations',
  'GET /api/v1/messages/conversations/archived':
    'v1/message/list-archived-conversations',
  'GET /api/v1/messages/conversations/:id': 'v1/message/get-messages',
  'POST /api/v1/messages/conversations/:id/archive': 'v1/message/archive',
  'POST /api/v1/messages/conversations/:id/unarchive': 'v1/message/unarchive',
  'GET /api/v1/messages/unread/count': 'v1/message/count-unread',

  // Entrance
  'DELETE /api/v1/entrances/:entranceId/documents/:documentId':
    'v1/entrance/unlink-document',
  'GET /api/v1/entrances/count': 'v1/entrance/count',
  'GET /api/v1/entrances/findRandom': 'v1/entrance/find-random',
  'GET /api/v1/entrances/publicCount': 'v1/entrance/public-count',
  'GET /api/v1/entrances/with-quality/massifs/:id':
    'v1/massif/get-entrances-data-quality',
  'GET /api/v1/entrances/with-quality/countries/:id':
    'v1/country/get-entrances-data-quality',
  'GET /api/v1/entrances/with-quality/countries/:countryId/regions/:regionId':
    'v1/region/get-entrances-data-quality',
  'GET /api/v1/entrances/:entranceId/featured-image':
    'v1/entrance/find-featured-image',
  'GET /api/v1/entrances/:id': 'v1/entrance/find',
  'GET /api/v1/entrances': 'v1/entrance/find-all',
  'PATCH /api/v1/entrances/:entranceId/cave/:caveId':
    'v1/entrance/move-to-cave',
  'POST /api/v1/entrances': 'v1/entrance/create',
  'POST /api/v1/entrances/check-rows': 'v1/entrance/check-rows',
  'POST /api/v1/entrances/import-rows': 'v1/entrance/import-rows',
  'PUT /api/v1/entrances/:id': 'v1/entrance/update',
  'PUT /api/v1/entrances/:id/new-entities':
    'v1/entrance/update-with-new-entities',
  'PUT /api/v1/entrances/:entranceId/documents/:documentId':
    'v1/entrance/add-document',
  'DELETE /api/v1/entrances/:id': 'v1/entrance/delete',
  'POST /api/v1/entrances/:id/restore': 'v1/entrance/restore',
  'PUT /api/v1/entrances/:entranceId/cavers/:caverId':
    'v1/caver/add-explored-entrance',
  'DELETE /api/v1/entrances/:entranceId/cavers/:caverId':
    'v1/caver/remove-explored-entrance',
  'PUT /api/v1/entrances/:entranceId/cavers/:caverId/practice':
    'v1/caver/practice',
  'DELETE /api/v1/entrances/:entranceId/cavers/:caverId/practice':
    'v1/caver/practice',

  // Notification
  'GET /api/v1/notifications/unread/count': 'v1/notification/count-unread',
  'GET /api/v1/notifications': 'v1/notification/find-all',
  'POST /api/v1/notifications/:notificationId/read':
    'v1/notification/mark-as-read',
  'PUT /api/v1/notifications/read': 'v1/notification/mark-as-read-batch',

  // Cave
  'DELETE /api/v1/caves/:id': 'v1/cave/delete',
  'POST /api/v1/caves/:id/restore': 'v1/cave/restore',
  'GET /api/v1/caves/:id': 'v1/cave/find',
  'GET /api/v1/caves/cumulated-length': 'v1/cave/cumulated-length',
  'GET /api/v1/caves': 'v1/cave/find-all',
  'POST /api/v1/caves': 'v1/cave/create',
  'PUT /api/v1/caves/:caveId/documents/:documentId': 'v1/cave/add-document',
  'PUT /api/v1/caves/:id': 'v1/cave/update',
  'DELETE /api/v1/caves/:caveId/documents/:documentId':
    'v1/cave/unlink-document',
  'PUT /api/v1/caves/:caveId/organizations/:organizationId':
    'v1/organization/add-explored-cave',
  'DELETE /api/v1/caves/:caveId/organizations/:organizationId':
    'v1/organization/remove-explored-cave',
  /**
   * @deprecated use api/v1/caves instead
   */
  'GET /api/v1/caves/findAll': 'v1/cave/find-all',

  // Partner
  'GET /api/v1/partners/count': 'v1/partner/count',
  'GET /api/v1/partners/:id': 'v1/organization/find',
  'GET /api/v1/partners': 'v1/organization/find-all',
  'GET /api/v1/partners/findForCarousel': 'v1/partner/find-for-carousel',
  'GET /api/v1/partners/findForCarousel/:skip/:limit':
    'v1/partner/find-for-carousel',

  /**
   * @deprecated use api/v1/partners instead
   */
  'GET /api/partners/:id': 'v1/organization/find',
  'GET /api/partners/findAll': 'v1/organization/find-all',
  'GET /api/partners/findForCarousel/:skip/:limit':
    'v1/partner/find-for-carousel',

  // Comment
  'POST /api/v1/comments': 'v1/comment/create',
  'PATCH /api/v1/comments/:id': 'v1/comment/update',
  'DELETE /api/v1/comments/:id': 'v1/comment/delete',
  'POST /api/v1/comments/:id/restore': 'v1/comment/restore',

  // Country
  'GET /api/v1/countries/:id': 'v1/country/find',
  'POST /api/v1/countries/:id/subscribe': 'v1/country/subscribe',
  'POST /api/v1/countries/:id/unsubscribe': 'v1/country/unsubscribe',
  'GET /api/v1/countries/:id/statistics': 'v1/country/get-statistics',
  'GET /api/v1/countries/count': 'v1/country/count',
  'GET /api/v1/countries': 'v1/country/find-all',
  'PUT /api/v1/countries/:id/organizations/:organizationId':
    'v1/country/set-organization',
  'DELETE /api/v1/countries/:id/organizations/:organizationId':
    'v1/country/remove-organization',

  // Region
  'GET /api/v1/countries/:countryId/regions/:regionId':
    'v1/region/find-by-country',
  'POST /api/v1/countries/:countryId/regions/:regionId/subscribe':
    'v1/region/subscribe',
  'POST /api/v1/countries/:countryId/regions/:regionId/unsubscribe':
    'v1/region/unsubscribe',
  'GET /api/v1/countries/:countryId/regions/:regionId/statistics':
    'v1/region/get-statistics',
  'GET /api/v1/countries/:countryId/regions/count': 'v1/region/count',
  'GET /api/v1/countries/:countryId/regions': 'v1/region/find-all-by-country',
  'PUT /api/v1/countries/:countryId/regions/:regionId/organizations/:organizationId':
    'v1/region/set-organization',
  'DELETE /api/v1/countries/:countryId/regions/:regionId/organizations/:organizationId':
    'v1/region/remove-organization',

  // Organization
  'GET /api/v1/organizations/count': 'v1/organization/count',
  'GET /api/v1/organizations/:id': 'v1/organization/find',
  'GET /api/v1/organizations': 'v1/organization/find-all',
  'POST /api/v1/organizations': 'v1/organization/create',
  'PUT /api/v1/organizations/:id': 'v1/organization/update',
  'DELETE /api/v1/organizations/:id': 'v1/organization/delete',
  'POST /api/v1/organizations/:id/restore': 'v1/organization/restore',
  'PUT /api/v1/organizations/:id/avatar': 'v1/organization/update-avatar',
  'DELETE /api/v1/organizations/:id/avatar': 'v1/organization/delete-avatar',

  /**
   * @deprecated use /v1/organizations route above instead
   */
  'GET /api/organizations/findAll': 'v1/organization/find-all',

  // Massif
  'GET /api/v1/massifs/count': 'v1/massif/count',
  'GET /api/v1/massifs/:id': 'v1/massif/find',
  'GET /api/v1/massifs': 'v1/massif/find-all',
  'POST /api/v1/massifs': 'v1/massif/create',
  'POST /api/v1/massifs/:id/subscribe': 'v1/massif/subscribe',
  'POST /api/v1/massifs/:id/unsubscribe': 'v1/massif/unsubscribe',
  'PUT /api/v1/massifs/:id': 'v1/massif/update',
  'GET /api/v1/massifs/:id/statistics': 'v1/massif/get-statistics',
  'DELETE /api/v1/massifs/:id': 'v1/massif/delete',
  'PUT /api/v1/massifs/:id/organizations/:organizationId':
    'v1/massif/set-organization',
  'DELETE /api/v1/massifs/:id/organizations/:organizationId':
    'v1/massif/remove-organization',
  'POST /api/v1/massifs/:id/restore': 'v1/massif/restore',
  'POST /api/v1/massifs/:id/mark-sensitive': 'v1/massif/mark-sensitive',
  'POST /api/v1/massifs/:id/unmark-sensitive': 'v1/massif/unmark-sensitive',
  'PUT /api/v1/massifs/:massifId/documents/:documentId':
    'v1/massif/add-document',
  'DELETE /api/v1/massifs/:massifId/documents/:documentId':
    'v1/massif/unlink-document',
  'GET /api/v1/massifs/:id/preview-sensitive': 'v1/massif/preview-sensitive',

  // Document
  'GET /api/v1/documents': 'v1/document/find-all',
  'GET /api/v1/documents/:id': 'v1/document/find',
  'GET /api/v1/documents/:id/children': 'v1/document/find-children',
  'GET /api/v1/documents/count': 'v1/document/count',
  'POST /api/v1/documents': 'v1/document/create',
  'POST /api/v1/documents/check-rows': 'v1/document/check-rows',
  'POST /api/v1/documents/import-rows': 'v1/document/import-rows',
  'PUT /api/v1/documents/:id': 'v1/document/update',
  'PUT /api/v1/documents/:id/new-entities':
    'v1/document/update-with-new-entities',
  'PUT /api/v1/documents/:id/validate': 'v1/document/validate',
  'PUT /api/v1/documents/validate': 'v1/document/multiple-validate',
  'DELETE /api/v1/documents/:id': 'v1/document/delete',
  'POST /api/v1/documents/:id/restore': 'v1/document/restore',

  // Document Type
  'GET /api/v1/documents/types': 'v1/document-type/find-all',
  'GET /api/v1/documents/types/:id': 'v1/document-type/find',

  // Bibliographic Metadata (Record)
  'GET /api/v1/bibliographic-metadata/:id/format/:format':
    'v1/bibliographic-metadata/get-record-format',
  'POST /api/v1/bibliographic-metadata/search':
    'v1/bibliographic-metadata/search',
  'GET /api/v1/bibliographic-metadata/sets':
    'v1/bibliographic-metadata/get-sets',
  'GET /api/v1/bibliographic-metadata/record/:id':
    'v1/bibliographic-metadata/get-record',
  'GET /api/v1/bibliographic-metadata/records':
    'v1/bibliographic-metadata/get-records',
  'GET /api/v1/bibliographic-metadata/identifiers':
    'v1/bibliographic-metadata/get-identifiers',
  'GET /api/v1/bibliographic-metadata/count': 'v1/bibliographic-metadata/count',
  'GET /api/v1/bibliographic-metadata/records-paginated':
    'v1/bibliographic-metadata/get-records-paginated',
  'GET /api/v1/bibliographic-metadata/identifiers-paginated':
    'v1/bibliographic-metadata/get-identifiers-paginated',

  // Description
  'PATCH /api/v1/descriptions/:id': 'v1/description/update',
  'POST /api/v1/descriptions': 'v1/description/create',
  'DELETE /api/v1/descriptions/:id': 'v1/description/delete',
  'POST /api/v1/descriptions/:id/restore': 'v1/description/restore',

  // Bot surface
  'GET /api/v1/bot-surface/quarantine': 'v1/bot-surface/quarantine',

  // Name
  'PATCH /api/v1/names/:id': 'v1/name/update',
  'POST /api/v1/names/:id/setAsMain': 'v1/name/set-as-main',

  // Location
  'POST /api/v1/locations': 'v1/location/create',
  'PUT /api/v1/locations/:id': 'v1/location/update',
  'DELETE /api/v1/locations/:id': 'v1/location/delete',
  'POST /api/v1/locations/:id/restore': 'v1/location/restore',

  // History
  'POST /api/v1/histories': 'v1/history/create',
  'PUT /api/v1/histories/:id': 'v1/history/update',
  'DELETE /api/v1/histories/:id': 'v1/history/delete',
  'POST /api/v1/histories/:id/restore': 'v1/history/restore',

  // Guideline
  'GET /api/v1/guidelines': 'v1/guideline/find-all',
  'POST /api/v1/guidelines': 'v1/guideline/create',
  'GET /api/v1/guidelines/:id': 'v1/guideline/find',
  'PATCH /api/v1/guidelines/:id': 'v1/guideline/update',
  'DELETE /api/v1/guidelines/:id': 'v1/guideline/delete',
  'POST /api/v1/guidelines/:id/restore': 'v1/guideline/restore',
  'GET /api/v1/guidelines/:id/snapshots': 'v1/guideline/get-snapshots',
  'POST /api/v1/guidelines/:id/rollback/:snapshotId': 'v1/guideline/rollback',
  // Uses a dedicated /by-entity prefix so entity lookups (entityType is a
  // string, entityId may be a non-numeric code like "FR") can never collide
  // with the numeric-:id routes above (e.g. /:id/snapshots, /:id/restore).
  'GET /api/v1/guidelines/by-entity/:entityType/:entityId':
    'v1/guideline/find-for-entity',

  // Rigging
  'POST /api/v1/riggings': 'v1/rigging/create',
  'PATCH /api/v1/riggings/:id': 'v1/rigging/update',
  'DELETE /api/v1/riggings/:id': 'v1/rigging/delete',
  'POST /api/v1/riggings/:id/restore': 'v1/rigging/restore',

  // Relevance ordering
  'PATCH /api/v1/locations/:id/move-relevance': 'v1/location/move-relevance',
  'PATCH /api/v1/descriptions/:id/move-relevance':
    'v1/description/move-relevance',
  'PATCH /api/v1/comments/:id/move-relevance': 'v1/comment/move-relevance',
  'PATCH /api/v1/riggings/:id/move-relevance': 'v1/rigging/move-relevance',
  'PATCH /api/v1/histories/:id/move-relevance': 'v1/history/move-relevance',

  // Document Subject
  'GET /api/v1/documents/subjects': 'v1/subject/find-all',
  'GET /api/v1/documents/subjects/:code': {
    action: 'v1/subject/find',
    skipAssets: false, // Disable this parameter to allow a dot in the url (for the code)
  },
  'POST /api/v1/documents/subjects/search/logical/or': 'v1/subject/search',

  // Document Identifier Types
  'GET /api/v1/documents/identifierTypes': 'v1/identifier-type/find-all',

  // Region
  'POST /api/v1/regions/search/logical/or': 'v1/region/search',

  // Rss
  'GET /api/v1/rss/:language': 'v1/rss/get-feed',
  /**
   * @deprecated use /v1 route above instead
   */
  'GET /api/rss/:language': 'v1/rss/get-feed',

  // Geo localisation
  'GET /api/v1/geoloc/countEntrances': 'v1/geoloc/count-entrances',
  'GET /api/v1/geoloc/entrances': 'v1/geoloc/find-entrances',
  'GET /api/v1/geoloc/entrancesCoordinates':
    'v1/geoloc/find-entrances-coordinates',
  'GET /api/v1/geoloc/networks': 'v1/geoloc/find-networks',
  'GET /api/v1/geoloc/networksCoordinates':
    'v1/geoloc/find-networks-coordinates',
  'GET /api/v1/geoloc/massifs': 'v1/geoloc/find-massifs',
  'GET /api/v1/geoloc/massifsCoordinates': 'v1/geoloc/find-massifs-coordinates',
  'GET /api/v1/geoloc/organizations': 'v1/geoloc/find-organizations',
  'GET /api/v1/geoloc/points': 'v1/geoloc/find-points',
  'GET /api/v1/geoloc/pointsCoordinates': 'v1/geoloc/find-points-coordinates',

  /**
   * @deprecated use geoloc/countEntrances instead
   */
  'GET /api/v1/geoloc/countEntries': 'v1/geoloc/count-entrances',
  /**
   * @deprecated use geoloc/organizations instead
   */
  'GET /api/v1/geoloc/grottos': 'v1/geoloc/find-organizations',
  /**
   * @deprecated use geoloc/networks instead
   */
  'GET /api/v1/geoloc/caves': 'v1/geoloc/find-networks',
  /**
   * @deprecated use geoloc/networksCoordinates instead
   */
  'GET /api/v1/geoloc/cavesCoordinates': 'v1/geoloc/find-networks-coordinates',

  // Search
  'POST /api/v1/search': 'v1/search/quick-search',
  'POST /api/v1/advanced-search': 'v1/search/advanced-search',
  'POST /api/v1/advanced-search/export': 'v1/search/advanced-search-export',
  'POST /api/v1/field-search': 'v1/search/field-search',

  // Language
  'GET /api/v1/languages/:id': 'v1/language/find',
  'GET /api/v1/languages': 'v1/language/find-all',

  // Convert
  'GET /api/v1/convert': 'v1/convert/convert',
  /**
   * @deprecated use /v1 route above instead
   */
  'GET /api/convert': 'v1/convert/convert',

  // License
  'GET /api/v1/licenses': 'v1/license/find-all',

  // File formats
  'GET /api/v1/file-formats': 'v1/file-format/find-all',

  // Option
  'GET /api/v1/options': 'v1/option/find-all',

  // DocumentDuplicate
  'DELETE /api/v1/document-duplicates': 'v1/document-duplicate/delete-many',
  'DELETE /api/v1/document-duplicates/:id': 'v1/document-duplicate/delete-one',
  'GET /api/v1/document-duplicates': 'v1/document-duplicate/find-all',
  'GET /api/v1/document-duplicates/:id': 'v1/document-duplicate/find',
  'POST /api/v1/documents/from-duplicate/:id':
    'v1/document-duplicate/create-from-duplicate',

  // EntranceDuplicate
  'DELETE /api/v1/entrance-duplicates': 'v1/entrance-duplicate/delete-many',
  'DELETE /api/v1/entrance-duplicates/:id': 'v1/entrance-duplicate/delete-one',
  'GET /api/v1/entrance-duplicates': 'v1/entrance-duplicate/find-all',
  'GET /api/v1/entrance-duplicates/:id': 'v1/entrance-duplicate/find',
  'POST /api/v1/entrances/from-duplicate/:id':
    'v1/entrance-duplicate/create-from-duplicate',

  // Snapshots
  'GET /api/v1/comments/:id/snapshots': 'v1/comment/get-snapshots',
  'GET /api/v1/descriptions/:id/snapshots': 'v1/description/get-snapshots',
  'GET /api/v1/documents/:id/snapshots': 'v1/document/get-snapshots',
  'GET /api/v1/entrances/:id/snapshots': 'v1/entrance/get-snapshots',
  'GET /api/v1/entrances/:id/all-snapshots': 'v1/entrance/get-all-snapshots',
  'GET /api/v1/histories/:id/snapshots': 'v1/history/get-snapshots',
  'GET /api/v1/locations/:id/snapshots': 'v1/location/get-snapshots',
  'GET /api/v1/riggings/:id/snapshots': 'v1/rigging/get-snapshots',

  // Changes
  'GET /api/v1/changes/recent': 'v1/change/get-recent',

  // Observation
  'POST /api/v1/observations/import': 'v1/observation/import',

  // Device
  'GET /api/v1/devices/search': 'v1/device/search',
  'GET /api/v1/devices/:id': 'v1/device/find',
  'POST /api/v1/devices': 'v1/device/create',
  'PATCH /api/v1/devices/:id': 'v1/device/update',
  'DELETE /api/v1/devices/:id': 'v1/device/delete',
  'POST /api/v1/devices/:id/restore': 'v1/device/restore',

  // Sensor Configuration (nested under devices)
  'POST /api/v1/devices/:deviceId/configurations':
    'v1/sensor-configuration/create',
  'GET /api/v1/devices/:deviceId/configurations/:id':
    'v1/sensor-configuration/find',
  'PATCH /api/v1/devices/:deviceId/configurations/:id':
    'v1/sensor-configuration/update',
  'DELETE /api/v1/devices/:deviceId/configurations/:id':
    'v1/sensor-configuration/delete',
  'POST /api/v1/devices/:deviceId/configurations/:id/restore':
    'v1/sensor-configuration/restore',

  // Point (#1733, #1961)
  'GET /api/v1/points': 'v1/point/find-all',
  'GET /api/v1/points/:id': 'v1/point/find',
  'POST /api/v1/points': 'v1/point/create',
  'PATCH /api/v1/points/:id': 'v1/point/update',
  'DELETE /api/v1/points/:id': 'v1/point/delete',
  'POST /api/v1/points/:id/restore': 'v1/point/restore',
  'GET /api/v1/points/:id/documents': 'v1/point/find-documents',
  'GET /api/v1/points/:id/positions': 'v1/point/find-positions',
  'PUT /api/v1/points/:id/file-positions/:fileId': 'v1/point/put-position',
  'DELETE /api/v1/points/:id/file-positions/:fileId':
    'v1/point/delete-position',
  'PUT /api/v1/points/:pointId/documents/:documentId': 'v1/point/add-document',
  'DELETE /api/v1/points/:pointId/documents/:documentId':
    'v1/point/unlink-document',
  'GET /api/v1/files/:fileId/points': 'v1/file/find-points',

  // Substance
  'GET /api/v1/substances': 'v1/substance/find',
  'POST /api/v1/substances': 'v1/substance/create',

  // SSO
  'POST /api/v1/sso/auth-token': 'v1/sso/auth-token',

  // Job (async batch operations)
  'GET /api/v1/jobs/:batchId': 'v1/job/find',

  //  ╦ ╦╔═╗╔╗ ╦ ╦╔═╗╔═╗╦╔═╔═╗
  //  ║║║║╣ ╠╩╗╠═╣║ ║║ ║╠╩╗╚═╗
  //  ╚╩╝╚═╝╚═╝╩ ╩╚═╝╚═╝╩ ╩╚═╝

  //  ╔╦╗╦╔═╗╔═╗
  //  ║║║║╚═╗║
  //  ╩ ╩╩╚═╝╚═╝
};
