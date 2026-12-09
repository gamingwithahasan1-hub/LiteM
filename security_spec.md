# LiteM Firestore Security Specification

## Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`trackStats`, `playlists`, `playlists/{playlistId}/tracks`) belongs strictly to the authenticated owner (`request.auth.uid == userId`) with verified email (`request.auth.token.email_verified == true`).
2. `ownerId` and `uid` fields must equal `request.auth.uid` and remain immutable after creation.
3. All `createdAt` / `addedAt` / `updatedAt` / `lastPlayedAt` timestamps must equal `request.time` (server timestamp).
4. All document IDs (`userId`, `videoId`, `playlistId`) must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.
5. `playCount` on `TrackStat` must be a non-negative integer (`>= 0`) and on update can only increase by 1 (or stay equal when toggling `liked`).
6. No arbitrary shadow fields are permitted (`keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` on update).

## Adversarial Payloads ("Dirty Dozen")
1. **Cross-user read**: Authenticated user A reads `/users/userB/trackStats/vid1` -> `PERMISSION_DENIED`.
2. **Cross-user write**: Authenticated user A writes `/users/userB/trackStats/vid1` with `ownerId: userA` -> `PERMISSION_DENIED`.
3. **Unverified email**: User with `email_verified: false` creates `/users/userA` -> `PERMISSION_DENIED`.
4. **Shadow field on create**: User A creates `/users/userA` with extra `isAdmin: true` -> `PERMISSION_DENIED`.
5. **Shadow field on update**: User A updates `/users/userA/trackStats/vid1` with extra `secretFlag: true` -> `PERMISSION_DENIED`.
6. **Fake timestamp**: User A creates `TrackStat` with client timestamp instead of `request.time` -> `PERMISSION_DENIED`.
7. **Immutable `createdAt` overwrite**: User A updates `TrackStat` and changes `createdAt` -> `PERMISSION_DENIED`.
8. **Immutable `ownerId` hijack**: User A updates `Playlist` changing `ownerId` -> `PERMISSION_DENIED`.
9. **ID poisoning**: User A creates `TrackStat` with 200-char or invalid-char `videoId` -> `PERMISSION_DENIED`.
10. **Oversized string**: User A creates `Playlist` with 500-char `name` -> `PERMISSION_DENIED`.
11. **Invalid enum**: User A sets `theme: "neon-purple"` on `UserProfile` -> `PERMISSION_DENIED`.
12. **Blanket list / orphan track**: User A lists `/users/userB/playlists` or creates a `PlaylistTrack` without an existing parent `Playlist` -> `PERMISSION_DENIED`.
