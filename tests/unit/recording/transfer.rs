//! The `tests` module of `src/recording/transfer.rs`, which declares this file
//! by path.

use super::*;
use crate::accounts::fixture::memory_accounts;

/// A row that is gone and one that cannot be read both leave the media where
/// it is, and only the second is a failure somebody has to be told of. Read as
/// the same answer, a lost delivery left its Drive file behind with no line in
/// the log.
#[tokio::test]
async fn an_unreadable_row_is_not_read_as_a_missing_one() {
    let accounts = Arc::new(memory_accounts());
    let gone = cleanup_scope(&accounts, "rec-gone").await.unwrap();
    assert!(!gone.mine && !gone.object);

    accounts
        .with(|c| c.execute_batch("DROP TABLE recordings"))
        .unwrap();
    assert!(cleanup_scope(&accounts, "rec-gone").await.is_err());
}
