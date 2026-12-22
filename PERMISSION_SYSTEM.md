# Permission Management System

## Overview

Grottocenter API implements a **Role-Based Access Control (RBAC) Level 1** system where users are assigned to roles and permissions are checked based on role membership. The system uses a combination of route-level policies and controller-level permission checks.

## User Roles

Roles are **not hierarchical**; for instance, an Administrator does not automatically inherit all permissions of a Moderator, nevertheless, **a user can be assigned multiple roles** cumulating their permissions.

### 1. **Visitor** (Anonymous Users)
- **Description**: Non-authenticated users
- **Permissions**:
  - View public cave/entrance/document/organisation/massif/person data
  - View points, their positions on eligible survey files and the visible markers on a drawing
  - Search through cave/entrance/document/organisation/massif/person/device data
  - View active legislation guidelines (list, single guideline by id, by geographic entity, and snapshots) — a
    soft-deleted guideline yields 404 by id, though its text stays readable through snapshots
  - View the organizations responsible for a country/region/massif
  - View complete entity history
  - View statistics
  - View all organization details
  - Access API documentation
  - Access API within the rate limits

### 2. **User** (Authenticated Users)
- **Description**: Default authenticated users role
- **Permissions**: All Visitor permissions plus:
  - **Content Management**:
    - Create caves, entrances, documents, massifs, organisations, comments, descriptions, locations, riggings, histories
    - Create legislation guidelines
    - Edit caves, entrances, documents, massifs, organisations, descriptions, locations, riggings, histories
    - Edit own comments
    - Edit any legislation guideline, including other users' (no ownership or role check)
    - Rollback any legislation guideline to a previous version, including other users' (guidelines are the only entity
      exposing a rollback route)
    - Associate/dissociate responsible organizations for any country, region, or massif
    - Set or clear their own entrance practice status (goal or explored)
    - Set main name for entities
  - **Scientific Data Management**:
    - Create devices and sensor configurations
    - Update own devices and sensor configurations
    - Import observation data (CSV/TSV)
    - Create and edit points, and set or remove their positions on eligible survey files
    - Attach a document to a point
  - **Messaging**:
    - Send and receive private messages
    - View, archive, and unarchive own conversations only
    - Read messages only in conversations where the user is a participant
  - **Notifications**:
    - View own notifications
    - Mark notifications as read
  - **Personal Management**:
    - Manage personal profile and settings
    - Join/leave organizations (own membership only)
  - **Organization Membership**:
    - Manage own organization memberships
    - Manage explored caves for organizations they belong to

### 3. **Leader** (Regional Leaders)
- **Description**: Contributors that others can refer to for questions
- **Permissions**: All User permissions plus:
  - **Regional Management**:
    - Subscribe/unsubscribe to country notifications
    - Subscribe/unsubscribe to massif notifications
    - Subscribe/unsubscribe to region notifications
  - **Data Export**:
    - Download full database export

### 4. **Moderator** (Content Reviewers)
- **Description**: Content reviewers and validators
- **Permissions**: All User permissions plus:
  - **Content Moderation**:
    - Soft-delete/restore any caves, entrances, documents, comments, descriptions, locations, riggings, histories,
      organisations, massifs (permanent deletion of these requires Administrator)
    - Soft-delete/restore legislation guidelines (permanent deletion of these requires Administrator)
    - View a soft-deleted legislation guideline by id, with the full detail representation
    - Delete/restore devices and sensor configurations (permanent deletion of these requires Administrator)
    - Update any device or sensor configuration (regardless of ownership)
    - Permanently delete author records (`type: AUTHOR`; deleting a `CAVER` account requires Administrator instead —
      see "Caver Deletion")
    - Update any user's comments
    - Unlink documents from caves, entrances, massifs, and points
    - Soft-delete and restore points, and view a soft-deleted point, its positions and its documents (permanent
      deletion requires Administrator)
    - Update documents that have modifications pending moderator approval
    - Validate documents
    - Manage duplicates (documents and entrances)
  - **Advanced Access**:
    - List and view soft-deleted organisations, entrances, massifs, caves, guidelines and documents (see "Soft
      Deletes")
    - Access moderation tools and interfaces
  - **Explored Cave Management**:
    - Add/remove explored caves for any organization

### 5. **Administrator** (System Administrators)
- **Description**: Technical responsible for the application
- **Permissions**: All User permissions plus:
  - **User Management**:
    - Assign/remove user roles
    - Manage any user accounts
    - Permanently delete caver accounts (`type: CAVER`; deleting an `AUTHOR` record requires Moderator instead —
      see "Caver Deletion")
    - Ban/unban users (revokes all active tokens)
    - View user lists (authors, contributors, users, banned, invalid-email)
    - View complete user information
    - Cancel any user's subscriptions
  - **MFA Management**:
    - Enroll MFA (generate TOTP secret)
    - Verify MFA enrollment (activate TOTP)
    - Reset MFA (requires password re-entry)
  - **System Operations**:
    - Import data from CSV files (documents and entrances)
    - System configuration and maintenance
  - **Content Moderation** (deletion and restore only; validation, duplicates and the rest are Moderator-only):
    - Soft-delete/restore caves, entrances, documents, comments, descriptions, locations, riggings, histories,
      organisations, massifs, devices and sensor configurations
    - Soft-delete, restore and permanently delete points, and view a soft-deleted point, its positions and its
      documents
    - Soft-delete/restore legislation guidelines — the only guideline operation an Administrator gates, since updating
      and rolling back them is open to any authenticated user
    - List and view soft-deleted organisations, entrances, massifs, caves, guidelines and documents, with the full
      representation (see "Soft Deletes")
  - **Sensitive Data Management**:
    - View coordinates of sensitive entrances
    - Remove sensitive flag from entrances
    - Modify coordinates of sensitive entrances
    - Mark/unmark massifs as sensitive (cascades to contained entrances)
    - Preview massif sensitivity impact
  - **Permanent Deletion** (`?isPermanent=1`, Administrator only — a Moderator gets a 403 before anything is written):
    - Permanently delete caves, entrances, documents, comments, descriptions, locations, riggings, histories,
      organisations, and massifs
    - Permanently delete devices, sensor configurations, and legislation guidelines
  - **Advanced Organization Management**:
    - Add/remove explored caves for any organization
    - Manage organization memberships for any user

## Comprehensive Permission Matrix

| Action                                                        | Visitor | User | Leader | Moderator | Administrator |
|---------------------------------------------------------------|---------|------|--------|-----------|---------------|
| **Public Data Access**                                        |
| View public cave/entrance/document/organisation/massif/person | ✅ | ✅ | ✅ | ✅ | ✅ |
| View non-sensitive coordinates                                | ✅ | ✅ | ✅ | ✅ | ✅ |
| Search content (including devices)                            | ✅ | ✅ | ✅ | ✅ | ✅ |
| View statistics                                               | ✅ | ✅ | ✅ | ✅ | ✅ |
| View history/snapshots                                        | ✅ | ✅ | ✅ | ✅ | ✅ |
| View active guidelines (list/by-id/by-entity/snapshots)       | ✅ | ✅ | ✅ | ✅ | ✅ |
| View responsible organizations of country/region/massif       | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Content Creation**                                          |
| Create caves/entrances/documents/organisations/massifs        | ❌ | ✅ | ✅ | ✅ | ✅ |
| Create comments/descriptions/locations/riggings/histories     | ❌ | ✅ | ✅ | ✅ | ✅ |
| Create guidelines                                             | ❌ | ✅ | ✅ | ✅ | ✅ |
| **Content Modification**                                      |
| Update caves/entrances/documents/organisations/massifs        | ❌ | ✅ | ✅ | ✅ | ✅ |
| Update descriptions/locations/riggings/histories (1)          | ❌ | ✅ | ✅ | ✅ | ✅ |
| Update own comments                                           | ❌ | ✅ | ✅ | ✅ | ✅ |
| Update any comment                                            | ❌ | ❌ | ❌ | ✅ | ❌ |
| Update/rollback any guideline (ownership not checked)         | ❌ | ✅ | ✅ | ✅ | ✅ |
| Set main name for entities                                    | ❌ | ✅ | ✅ | ✅ | ✅ |
| Move entrance to another cave                                 | ❌ | ✅ | ✅ | ✅ | ✅ |
| Reorder descriptions/locations/riggings/histories/comments (1) | ❌ | ✅ | ✅ | ✅ | ✅ |
| **Soft-deleted Content Management**                           |
| Soft delete core content (caves/entrances/documents/etc.) (1) | ❌ | ❌ | ❌ | ✅ | ✅ |
| List/view soft-deleted core content and guidelines            | ❌ | ❌ | ❌ | ✅ | ✅ |
| Restore core content (caves/entrances/documents/etc.) (1)     | ❌ | ❌ | ❌ | ✅ | ✅ |
| Soft delete/restore guidelines                                | ❌ | ❌ | ❌ | ✅ | ✅ |
| Permanently delete core content (caves/entrances/docs/etc.)   | ❌ | ❌ | ❌ | ❌ | ✅ |
| Permanently delete guidelines                                 | ❌ | ❌ | ❌ | ❌ | ✅ |
| **Document Management**                                       |
| Validate documents                                            | ❌ | ❌ | ❌ | ✅ | ❌ |
| Manage document duplicates                                    | ❌ | ❌ | ❌ | ✅ | ❌ |
| Link a document to a cave/entrance/massif                     | ❌ | ✅ | ✅ | ✅ | ✅ |
| Unlink documents from entities                                | ❌ | ❌ | ❌ | ✅ | ❌ |
| Update a document with modifications pending approval         | ❌ | ❌ | ❌ | ✅ | ❌ |
| **Scientific Domain (Devices, Sensors, Observations)**        |
| View device/sensor configuration details                      | ✅ | ✅ | ✅ | ✅ | ✅ |
| Search devices                                                | ✅ | ✅ | ✅ | ✅ | ✅ |
| Create devices/sensor configurations                          | ❌ | ✅ | ✅ | ✅ | ✅ |
| Update own devices/sensor configurations                      | ❌ | ✅ | ✅ | ✅ | ✅ |
| Update any device/sensor configuration                        | ❌ | ❌ | ❌ | ✅ | ❌ |
| Soft delete devices/sensor configurations                     | ❌ | ❌ | ❌ | ✅ | ✅ |
| Restore devices/sensor configurations                         | ❌ | ❌ | ❌ | ✅ | ✅ |
| Permanently delete devices/sensor configurations              | ❌ | ❌ | ❌ | ❌ | ✅ |
| View points, their positions and the points on a drawing     | ✅ | ✅ | ✅ | ✅ | ✅ |
| Create/update points, set/remove their positions              | ❌ | ✅ | ✅ | ✅ | ✅ |
| Attach a document to a point                                  | ❌ | ✅ | ✅ | ✅ | ✅ |
| Soft delete/restore points, view a soft-deleted point         | ❌ | ❌ | ❌ | ✅ | ✅ |
| Permanently delete points                                     | ❌ | ❌ | ❌ | ❌ | ✅ |
| Import observation data                                       | ❌ | ✅ | ✅ | ✅ | ✅ |
| **Organization Management**                                   |
| Join/leave own organizations                                  | ❌ | ✅ | ✅ | ✅ | ✅ |
| Revoke any user's organization membership                     | ❌ | ❌ | ❌ | ❌ | ✅ |
| **Responsible Organization Associations**                     |
| Associate organization with country/region/massif             | ❌ | ✅ | ✅ | ✅ | ✅ |
| Dissociate organization from country/region/massif            | ❌ | ✅ | ✅ | ✅ | ✅ |
| **Explored Cave Management**                                  |
| Add/remove explored caves (own orgs)                          | ❌ | ✅ | ✅ | ✅ | ✅ |
| Add/remove explored caves (any org)                           | ❌ | ❌ | ❌ | ✅ | ✅ |
| **Messaging**                                                 |
| Send/receive private messages                                 | ❌ | ✅ | ✅ | ✅ | ✅ |
| View/archive/unarchive own conversations                      | ❌ | ✅ | ✅ | ✅ | ✅ |
| View another user's conversations                             | ❌ | ❌ | ❌ | ❌ | ❌ |
| **Notifications**                                             |
| View and manage own notifications                             | ❌ | ✅ | ✅ | ✅ | ✅ |
| **Subscriptions**                                             |
| Subscribe to country/massif/region                            | ❌ | ❌ | ✅ | ❌ | ❌ |
| Cancel any user's subscriptions                               | ❌ | ❌ | ❌ | ❌ | ✅ |
| **Sensitive Data Access**                                     |
| View sensitive entrance coordinates                           | ❌ | ❌ | ❌ | ❌ | ✅ |
| Modify sensitive entrance coordinates                         | ❌ | ❌ | ❌ | ❌ | ✅ |
| Remove sensitive flag from entrances                          | ❌ | ❌ | ❌ | ❌ | ✅ |
| Change the sensitivity of an entrance whose sensitivity is locked | ❌ | ❌ | ❌ | ❌ | ✅ |
| Update/reorder/soft delete/restore locations of a sensitive entrance | ❌ | ❌ | ❌ | ❌ | ✅ |
| Mark/unmark massif as sensitive                               | ❌ | ❌ | ❌ | ❌ | ✅ |
| Preview massif sensitivity impact                             | ❌ | ❌ | ❌ | ❌ | ✅ |
| **User Management**                                           |
| View user lists (authors, contributors, users)                | ❌ | ❌ | ❌ | ❌ | ✅ |
| View banned users list                                        | ❌ | ❌ | ❌ | ❌ | ✅ |
| Ban/unban users                                               | ❌ | ❌ | ❌ | ❌ | ✅ |
| Manage user roles                                             | ❌ | ❌ | ❌ | ❌ | ✅ |
| Delete a caver account (`type: CAVER`, permanent)             | ❌ | ❌ | ❌ | ❌ | ✅ |
| Delete an author record (`type: AUTHOR`, permanent)           | ❌ | ❌ | ❌ | ✅ | ❌ |
| **Authentication & MFA**                                      |
| Enroll MFA (generate TOTP secret)                             | ❌ | ❌ | ❌ | ❌ | ✅ |
| Verify MFA enrollment                                         | ❌ | ❌ | ❌ | ❌ | ✅ |
| Reset own MFA                                                 | ❌ | ❌ | ❌ | ❌ | ✅ |
| **System Operations**                                         |
| Import data from CSV (documents/entrances)                    | ❌ | ❌ | ❌ | ❌ | ✅ |
| Download full database export                                 | ❌ | ❌ | ✅ | ❌ | ❌ |

(1) Except the locations of a sensitive entrance: updating, reordering, soft-deleting and restoring them is reserved to
Administrators (see [Sensitive Entrance Data](#sensitive-entrance-data)).

## Special Permission Cases

### Sensitive Entrance Data
- **Coordinates**: Only Administrators can view coordinates of sensitive entrances
- **Locations**: Sensitive entrance location descriptions are hidden from non-Administrators
- **Modification**: Only Administrators can remove the sensitive flag or modify coordinates of sensitive entrances, on
  `PUT /entrances/{id}` as on `PUT /entrances/{id}/new-entities`
- **Location changes**: Only Administrators can update, reorder, soft-delete or restore the locations of a sensitive
  entrance; a duplicate merge by a non-Administrator (`PUT /entrances/{id}/new-entities`) keeps them as they are
- **Creation**: Any authenticated user can mark an entrance as sensitive, but coordinates are then hidden from their own
  view
- **Restriction**: Once marked as sensitive, only Administrators can unmark an entrance (remove the sensitive flag)

### Massif Sensitivity
- **Mark sensitive**: Only Administrators can mark a massif as sensitive, which cascades to all non-sensitive entrances contained within it
- **Unmark sensitive**: Only Administrators can unmark a massif (does not cascade removal to individual entrances)
- **Preview**: Only Administrators can preview how many entrances would be affected by marking a massif as sensitive

### Organization-Based Permissions
- **Membership Management**: Users can only manage their own organization memberships
- **Explored Cave Management**: Organization members can add/remove explored caves for organizations they belong to
- **Administrative Override**: the two operations are gated differently — either Moderator or Administrator can manage
  any organization's explored caves, but managing another user's memberships requires `ADMINISTRATOR` (a Moderator
  cannot)

### Legislation Guidelines
Guidelines are legal/regulatory notes attached to one or more geographic entities (country, region, massif).

- **Read**: Public for *active* guidelines — list, single-guideline lookup by id, by-entity lookup, and snapshots require
  no authentication. The by-id route is gated `['validateId']` only, and that policy rejects through `res.notFound`, so a
  malformed id and a missing one are indistinguishable — both yield `404`. Since #1804 the by-id route additionally
  reveals **soft-deleted** guidelines to a Moderator **or** an Administrator: `guideline/find.js` reads the optional
  `req.token` that the `parseAuthToken` middleware populates on any route and, when either group is present, returns
  `200` with the full hydrated `GuidelineDetail` and `isDeleted: true`. It accepts either role because those are exactly
  the two roles that can delete and restore a guideline, and it returns the **complete** representation, so the front end
  can render the deleted state and the restore action after a page reload. Since #1931 the core-content `find`
  controllers follow the same rule (see "Soft Deletes"); unlike them, the guideline route answers `404`, not the
  reduced `toDeletedEntity` shape, to unprivileged callers. Anonymous callers, a plain User and a Leader still receive `404`, with the same
  message as a missing id, so the deleted row's existence is not leaked.
  Hiding the live row was never a redaction anyway — `get-snapshots` is public and queries `h_guideline` by `t_id`
  without consulting the live row or its `isDeleted` flag, while the update trigger snapshots the pre-delete title,
  description and language on soft-delete, so an unauthenticated caller can still read a soft-deleted guideline's text
  via `GET /api/v1/guidelines/:id/snapshots`. Treat soft-deleting a guideline as unpublishing it, not as redacting it
- **Write paths still refuse a deleted guideline**: `PATCH /guidelines/:id` and
  `POST /guidelines/:id/rollback/:snapshotId` return `404` when `isDeleted` is true, for **every** role including
  Moderators and Administrators (matching `entrance/update.js`, `massif/update.js` and `device/update.js`). Restore is
  the only operation that accepts a deleted row. So a Moderator can now *read* a deleted guideline but still cannot edit
  it in place — which is also what keeps the audit trail honest, since `change_guideline()` only emits an `update` row in
  `t_last_change` when `NEW.is_deleted = false`
- **Create**: Any authenticated user; no role check. At least one country, region, or massif must be referenced
- **Update**: Any authenticated user; no ownership and no role check — `tokenAuth` is the only gate, so a plain user can
  edit another user's guideline, as with most other content
- **Rollback**: Same rule as update — any authenticated user, no ownership or role check. Guidelines are currently the
  only entity exposing a rollback route
- **Geographic scope on update**: unlike create, `PATCH` accepts clearing every association, so a guideline can end up
  attached to no country, region, or massif. The at-least-one rule is enforced on create only
- **Soft delete/restore**: Moderator or Administrator only — neither the author nor a plain user can delete a guideline
- **Permanent delete**: Administrator only, via `?isPermanent=1`. Performed as a two-phase delete that first clears the
  country/region/massif junction rows and history
- **Asymmetry to note**: editing is open to every authenticated user while deletion requires a Moderator or an
  Administrator, so any user can rewrite or roll back a guideline they must ask a moderator to remove

### Responsible Organization Associations
Countries, regions, and massifs can be linked to the organizations in charge of managing them and their caves.

- **Read**: Public — associated organizations are returned inline by `v1/country/find`, `v1/massif/find`, and
  `v1/region/find-by-country` (note: `v1/region/find` does not include them)
- **Associate/dissociate**: Any authenticated user; gated only by the `tokenAuth` and `validateId` policies, with no
  role check and no organization-membership check in the controllers or `GeoAssociationService`
- **Not ownership-scoped**: unlike explored-cave management, a user does **not** need to belong to the organization
  being associated
- **Attribution**: the acting user is recorded as `author` on creation and as `reviewer` on re-association; removal is
  not attributed
- **Soft-deleted organizations**: cannot be newly associated (the lookup filters on `isDeleted: false`), but existing
  associations are still returned by reads, flagged with `isDeleted` and a `redirectTo` pointer

### Owner-Based Access Control
- **Content Ownership**: Users can modify any content except other users' comments and documents that have modifications
  pending moderator approval (`modifiedDocJson` set)
- **Moderator Override**: Moderators can modify any content regardless of ownership. There is no ownership check left for
  `ADMINISTRATOR` to override — updating another user's comment, or a document with pending modifications, checks
  `MODERATOR` alone and does not accept `ADMINISTRATOR` as an alternative
- **Comment Updates**: Users can update their own comments; Moderators can update any comments. Comments are now the only
  entity whose update path is ownership-scoped
- **Guideline Updates**: Any authenticated user can update and roll back any guideline, their own or not — the update and
  rollback controllers perform no ownership or role check

### Entrance Practice Status

`PUT` and `DELETE /entrances/{entranceId}/cavers/{caverId}/practice` require authentication as the profile owner.
The legacy exploration routes still allow moderators and administrators to add or remove explorations for other people.
Adding an exploration converts an existing goal. Removing an exploration leaves a goal intact.

Both lists are public on person profiles. Sensitive coordinates are visible only to administrators.
A soft-deleted or redirected entrance stays linked, becomes ineligible for writes, and is hidden until restored.
Permanent merges transfer the links, giving `explored` precedence over `goal`.

### Document Linking
Linking and unlinking are **not** gated symmetrically for caves, entrances, and massifs:
- **Link** (`add-document`): any authenticated user — the controllers perform no role check at all
- **Unlink** (`unlink-document`): `MODERATOR` only, and `ADMINISTRATOR` is *not* accepted as an alternative

So an ordinary user can attach a document to a cave but cannot detach it again, and a non-Moderator Administrator
cannot detach it either.

### Snapshot and History Access
- **Public History**: Available to all users for non-sensitive content
- **Sensitive History**: Historical data for sensitive entrances requires Administrator privileges

### Scientific Domain Access
- **Devices**: Any authenticated user can create devices; update requires ownership or Moderator role; soft delete and restore require Moderator or Administrator; permanent delete requires Administrator
- **Sensor Configurations**: Same permission model as devices — scoped under a device (nested resource)
- **Points**: Wiki-style, like caves and entrances — any authenticated user can create a point, update any point
  (label, entrance or network, underground flag, coordinates), set or remove its positions on eligible survey files and attach a document to
  it; reading (details, positions, documents, search and map endpoints) is public. Detaching a document requires
  Moderator; soft delete and restore require Moderator or Administrator; permanent delete requires Administrator and is
  refused (409) while observations, riggings or histories reference the point. A soft-deleted point, its positions and
  its documents are returned to Moderators and Administrators only (404 for anyone else); lists and map endpoints
  never return it
- **Observation Import**: Any authenticated user can import observation data via CSV/TSV. `v1/observation/import` is
  gated by `tokenAuth` alone — neither the controller nor `ObservationImportService` performs a role check, so a plain
  User can bulk-create observation entities (up to a 100 MB file). **This openness is intended**: observation upload is
  a core contributor workflow, unlike the document/entrance CSV imports, which are admin-driven and require the
  Administrator role. Do not "fix" the missing role check here
- **Owner-based update**: The original author of a device or sensor configuration can update it; Moderators can update
  any device or sensor configuration regardless of ownership. Note the in-code comment says "moderator/admin", but both
  controllers check `MODERATOR` only, so a non-Moderator Administrator cannot update another user's device

### Ban/Unban
- Only Administrators can ban or unban users
- Banning a user revokes all their active JWT tokens immediately
- A user cannot ban themselves

### MFA (Multi-Factor Authentication)
- MFA is restricted to Administrators only — both `enroll` and `reset` check for Administrator role
- Enrollment and verification use a dedicated `mfaEnrollmentAuth` policy with a restricted token (subject `MfaEnrollment`)
- The `verify` endpoint doesn't have an explicit role check, but it's gated by the MFA enrollment token which is only issued during the admin enrollment flow
- MFA reset requires a standard `tokenAuth` (full authentication token) plus Administrator role plus password re-entry to prevent stolen-token abuse

## Security Features

### JWT Token Authentication
- All authenticated endpoints require valid JWT tokens
- Tokens contain user ID and role memberships
- Tokens are validated by the `tokenAuth` policy, which accepts only subject `Authentication`
- The `parseAuthToken` middleware sets `req.token` only for `Authentication` tokens; a token with any other subject
  leaves the request anonymous, so public routes never grant role-based extras to it
- Tokens can be revoked via the ban mechanism (iat-based blacklist)

### Token Blacklist
- Backed by `t_token_blacklist` table with in-memory cache
- Stores a `revoked_before` timestamp per user
- Tokens with `iat < revoked_before` are considered revoked
- Used by the ban system to invalidate all tokens for a user

### MFA Enrollment Tokens
- Separate token type with subject `MfaEnrollment`
- Only accepted by MFA-specific endpoints (`enroll`, `verify`)
- `parseAuthToken` puts it in `req.mfaEnrollmentToken`, never in `req.token`, even though it carries the admin's
  groups: `tokenAuth` routes answer `401` and public routes treat the caller as anonymous
- Full authentication tokens are rejected by MFA enrollment endpoints
- Only Administrators can initiate the enrollment flow

### Ownership-Based Access
- Users can modify their own content
- Only comments and documents pending approval are ownership-scoped on update, and both accept `MODERATOR` alone as the
  override — `ADMINISTRATOR` is not accepted anywhere as an ownership override. See "Owner-Based Access Control"
- Organization members can manage their organization's explored caves

### Sensitive Data Protection
- Sensitive entrance coordinates are hidden from everyone except Administrators
- Only Administrators can modify sensitive entrance coordinates
- Massif-level sensitivity cascades to contained entrances

### Soft Deletes
- Content is soft-deleted (marked as deleted, not removed)
- **One rule for every soft-deletable entity** (caves, entrances, documents, comments, descriptions, locations,
  riggings, histories, organisations, massifs, guidelines, devices, sensor configurations) — roles are not
  hierarchical, so each controller checks both groups explicitly:
  - **Soft delete and restore**: Moderator **or** Administrator
  - **Permanent delete** (`?isPermanent=1`): Administrator. The check runs right after the parameter is read, before
    any write, so a Moderator asking for it gets a 403 and the entity is left untouched (not even soft-deleted)
- **Listing and viewing soft-deleted records** (#1931): Moderator **or** Administrator, through
  `RightService.canViewDeleted`, for organisations, entrances, massifs, caves, guidelines and documents:
  - The collections `GET /api/v1/{organizations,entrances,massifs,caves,guidelines,documents}` list the active records
    by default and, with `isDeleted=true`, the soft-deleted ones only (merged ones included). Anyone else asking for
    `isDeleted=true` gets a 403. The boolean is validated first, so a malformed value is a 400 for every caller
  - The `find` controllers return the full record with `isDeleted: true` to either role. Unprivileged callers keep their
    previous answer: `404` for caves, entrances and guidelines, the reduced `toDeletedEntity` shape for organisations,
    massifs and documents
  - Seeing deleted content grants nothing else: the coordinates of a sensitive entrance stay hidden from a Moderator who
    is not an Administrator, in the lists as in the details
- **Cavers are not part of this flow at all** — deleting a caver is always permanent and there is no restore
  endpoint. See "Caver Deletion" below
- Permanent deletion of devices is blocked if they have associated sensor configurations
- Permanent deletion of sensor configurations is blocked if they have associated time series

### Caver Deletion
Cavers are the one entity with no soft-delete flow: `api/controllers/v1/caver/delete.js` ends in
`TCaver.destroyOne`, so the row is always removed and there is no `caver/restore` endpoint. Which role is required
depends on the caver's `type`, and the two roles are **not** interchangeable (lines 27-30):

| Caver `type` | Required role   |
|--------------|-----------------|
| `CAVER`      | `ADMINISTRATOR` |
| `AUTHOR`     | `MODERATOR`     |

A Moderator therefore cannot delete a registered caver account, and an Administrator who does not also hold the
Moderator role cannot delete an author record.

Two further rules apply regardless of role:
- Caver id 8 (`DEFAULT_DELETED_CAVER_ID`) can never be deleted — it is the placeholder that inherits authorship of
  deleted cavers' contributions
- Passing `entityId` merges the caver's references into the target caver instead of orphaning them; without it,
  `author` is reassigned to caver 8, `reviewer` is nulled, and notifications are destroyed. **This covers only the
  fixed model list in the controller** — see the limitation below

**Known limitation — the delete path does not cover every table referencing `t_caver`.** The controller reassigns an
explicit list: the `T`/`H` pairs for caves, entrances, grottos, massifs, locations, riggings, comments, documents,
histories, names, descriptions, plus `TCrs`, `TPoint`, the duplicate tables, notifications, `TLastChange`,
`TTokenBlacklist`, and the caver's own collections. It does **not** touch:
- `TGuideline` / `HGuideline` (`author`, `reviewer`)
- `JOrganizationCountry` / `JOrganizationRegion` / `JOrganizationMassif` (`author`, `reviewer`)
- the scientific-data tables — `t_device`, `t_sensor_configuration`, `t_observation`, `t_time_series`,
  `t_contamination`, `t_human_activity`, `t_substance`
- `TTimeSeriesQualityLog.changedBy` (`t_time_series_quality_log.changed_by`) and `TJobBatch.initiator`
  (`t_job_batch.id_initiator`)

Every one of these has a foreign key to `t_caver(id)` with **no `ON DELETE` action**, so a single surviving row is
enough to make the final `destroyOne` fail.

**The failure is not clean.** All of the reassignments, collection cleanups, and notification/`TLastChange` deletions
run *before* `TCaver.destroyOne`, and the controller uses no transaction, so those writes have already committed by the
time the delete is rejected. A blocked deletion therefore leaves the caver **partially merged**: contributions in the
handled tables are already repointed at the merge target (or at caver 8), group memberships, subscriptions, and
explored-entrance links are already cleared, and notifications are already destroyed — while the caver row itself
survives, still referenced by whichever unhandled table blocked the delete. Re-running the request after repointing
those rows by hand will complete the deletion, but the intermediate state is not recoverable by retrying alone.

The role rules above still describe who is *authorized* to attempt the deletion.

## Known Permission Inconsistencies

These record **current observed behaviour**. They follow from the fact that roles are not hierarchical (see "User Roles")
combined with per-controller role checks — so a capability that reads as "administrative" may in fact be gated on the
Moderator group alone.

Item 1 is **accepted behaviour**: in practice Administrators are granted every group, so they cumulate Moderator
powers and are not blocked. Item 2 is **intended behaviour** introduced deliberately, recorded here because it reads as
an inconsistency. The delete/restore gating discrepancies formerly listed here were resolved in
[#1796](https://github.com/GrottoCenter/grottocenter-api/issues/1796), and the read of soft-deleted content in
[#1931](https://github.com/GrottoCenter/grottocenter-api/issues/1931) (see "Soft Deletes").

1. **Administrators cannot moderate core content** — *accepted, not a defect.* An Administrator who does not also hold
   the Moderator role receives a 403 when validating a document or managing duplicates (soft-deleting and restoring
   accept either role since #1796). Administrators are normally granted all groups, so they cumulate Moderator powers
   in practice. The matrix marks these ❌ for Administrator because it records what each role grants **on its own**.
2. **Guidelines are writable by anyone but deletable only by Moderators or Administrators.** `guideline/update` and
   `guideline/rollback` perform no ownership or role check, so any authenticated user can rewrite or roll back any
   guideline, while `guideline/delete` requires Moderator or Administrator. Rollback is the sharper edge: it replaces
   the live title, description, and language from an arbitrary snapshot, giving any user a one-request way to revert
   another user's edits. Deliberate — it matches how caves, entrances, and documents are already open to any
   authenticated user — but it leaves comments as the only ownership-scoped update path.

If any of these are corrected in code, update the matrix rows and the "Soft Deletes" section together.

## Architecture

### Three-Layer Permission Model

1. **Route Level** (`config/policies.js`)
- `false` - Blocked (default)
- `true` - Public access (no authentication required)
- `'tokenAuth'` - Requires valid JWT token
- `'mfaEnrollmentAuth'` - Requires valid MFA enrollment token
- `['validateId']` - Public access with ID validation (e.g. `v1/guideline/find`, the single-guideline read route)
- `['validateId', 'tokenAuth']` - Authenticated with ID validation
- `['tokenAuth', 'validateId']` - Same pair in the opposite order, used by the responsible-organization association
  routes. Policies run in sequence, so the order decides which rejection an unauthenticated request with a malformed ID
  receives: this order returns `401` first, whereas `['validateId', 'tokenAuth']` rejects the ID before checking the token

**Routes that deliberately omit `validateId`**: two guideline routes validate the `:id` in the controller instead, for
different reasons:
- `v1/guideline/rollback` — the route carries a second parameter, `:snapshotId`, which is an ISO date string.
  `validateId` requires an integer, so applying it would reject every otherwise-valid rollback request
- `v1/guideline/get-snapshots` — takes only a numeric `:id` and *could* use `validateId`; it omits the policy because
  the controller already performs its own numeric check

2. **Controller Level** (`RightService.hasGroup()`)
- Role-based permission checks
- Owner-based access control

3. **Business Logic Level**
- Resource-specific permissions
- Contextual access control
- FK guards for permanent deletion

## Implementation Details

### Database Schema

```sql
-- User groups/roles
CREATE TABLE t_group (
  id smallserial PRIMARY KEY,
  name varchar(200) NOT NULL,
  comments varchar(1000)
);

-- User-to-group assignments
CREATE TABLE j_caver_group (
  id_caver int4 NOT NULL,
  id_group int2 NOT NULL,
  PRIMARY KEY (id_caver, id_group)
);

-- Token blacklist for ban/revocation
CREATE TABLE t_token_blacklist (
  id_caver int4 PRIMARY KEY,
  revoked_before timestamp NOT NULL
);
```

### Code Examples

#### Route-Level Policy
```javascript
// config/policies.js
module.exports.policies = {
  '*': false, // Deny all by default
  'v1/entrance/find': true, // Public access
  'v1/entrance/create': 'tokenAuth', // Requires authentication
  'v1/mfa/enroll': ['mfaEnrollmentAuth'], // Requires MFA enrollment token
  'v1/device/update': ['validateId', 'tokenAuth'], // ID validation + auth
};
```

#### Role-Based Permission Check
```javascript
// In controllers
const hasRight = RightService.hasGroup(
  req.token.groups,
  RightService.G.MODERATOR
);
if (!hasRight) {
  return res.forbidden('You are not authorized to perform this action.');
}
```

#### Owner-Based Access Control
```javascript
// Users can edit their own content, moderators can edit any content
if (req.token.id !== resource.author) {
  const hasModeratorRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.MODERATOR
  );
  if (!hasModeratorRight) {
    return res.forbidden('You can only edit your own content.');
  }
}
```

#### Organization Membership Check
```javascript
// Check if user is member of organization for cave explorer management
const memberQuery = `
  SELECT 1 FROM j_grotto_caver
  WHERE id_caver = $1 AND id_grotto = $2
`;
const memberResult = await sails.sendNativeQuery(memberQuery, [
  req.token.id,
  organizationId,
]);
const isMember = memberResult.rows.length > 0;

if (!hasAdminRight && !hasModeratorRight && !isMember) {
  return res.forbidden('You are not authorized to manage cave explorers.');
}
```

#### Sensitive Data Access Control
```javascript
// Hide coordinates and locations for sensitive entrances
result.latitude = !isSensitive || meta?.hasCompleteViewRight === true
  ? parseFloat(source.latitude)
  : null;
result.longitude = !isSensitive || meta?.hasCompleteViewRight === true
  ? parseFloat(source.longitude)
  : null;
result.locations = !source.isSensitive || meta?.hasCompleteViewRight === true
  ? toList('locations', source, toSimpleLocation)
  : [];
```

#### Permanent Delete with FK Guard
```javascript
// Permanent deletion gated by foreign key check
if (isPermanent) {
  if (!hasAdminRight) {
    return res.forbidden('You are not authorized to permanently delete.');
  }
  // Soft-delete first (phase 1)
  if (!entity.isDeleted) {
    await TDevice.destroyOne({ id: entityId });
  }
  // FK guard: block hard delete if children exist
  const childCount = await TSensorConfiguration.count({ device: entityId });
  if (childCount > 0) {
    return res.conflict('Cannot permanently delete: has associated children.');
  }
  // Hard delete (phase 2)
  await TDevice.destroyOne({ id: entityId });
}
```

## Adding New Permissions

### 1. Route-Level Permission
Add to `config/policies.js`:
```javascript
'v1/new-endpoint/action': 'tokenAuth',
```

### 2. Role-Based Permission
Add to controller:
```javascript
const hasRight = RightService.hasGroup(
  req.token.groups,
  RightService.G.REQUIRED_ROLE
);
```

### 3. New Role
1. Add to `t_group` table
2. Update `RightService.G` constants
3. Add permission checks in relevant controllers

### 4. Organization-Based Permission
Add membership check:
```javascript
const isMember = await checkOrganizationMembership(req.token.id, organizationId);
if (!hasAdminRight && !isMember) {
  return res.forbidden('You must be a member of this organization.');
}
```

### 5. Sensitive Data Permission
Add sensitive data check:
```javascript
const hasCompleteViewRight = RightService.hasGroup(
  req.token.groups,
  RightService.G.ADMINISTRATOR
);
// Use hasCompleteViewRight in converters to show/hide sensitive data
```
