/**
 * Compatibility wrapper for legacy mongo-to-postgres v0.0.5 API.
 * Original upstream implementation is preserved in reference/mongo-to-postgres-v0.0.5/.
 *
 * Note: Unlike v0.0.5, this wrapper never calls process.exit() and properly rejects on errors.
 */
export default async function legacyMigrate() {
  throw new Error(
    'Direct legacy mongo-to-postgres() call is deprecated in DataBridge v1.0.0. ' +
    'Use @databridge/migration-core or the DataBridge CLI/API with a validated JSON mapping. ' +
    'See docs/REFERENCE_AUDIT.md and README.md for the migration guide.'
  );
}
