use crate::web::owner::{Owner, origin_is_this_server};
use crate::web::{AppState, json_response, retry_after};
use axum::extract::{FromRequestParts, Path};
use axum::http::{Method, StatusCode, header, request::Parts};
use axum::response::{IntoResponse, Response};
use serde_json::json;

/// The verified caller, and the path as the route decodes it.
pub(super) struct VerifiedPeer(pub Owner, pub String);
impl FromRequestParts<AppState> for VerifiedPeer {
    type Rejection = Response;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Response> {
        let owner = Owner::from_request_parts(parts, state).await?;
        if !owner.user.identity_verified {
            return Err(json_response(
                StatusCode::FORBIDDEN,
                json!({"code":"verified_identity_required"}),
            ));
        }
        if !matches!(parts.method, Method::GET | Method::HEAD | Method::OPTIONS)
            && !origin_is_this_server(&parts.headers, &parts.uri, state.config.production)
        {
            return Err(json_response(
                StatusCode::FORBIDDEN,
                json!({"code":"origin_mismatch"}),
            ));
        }

        // Limited by the decoded path, since the handler decides by that:
        // `%73napshot` reaches the snapshot route and belongs in its bucket. A
        // path that decodes to no text reaches no route, and spends the same
        // bucket rather than being decoded a second way.
        let path = Path::<String>::from_request_parts(parts, state).await;
        let snapshot = parts.method == Method::PUT
            && path
                .as_ref()
                .map_or(true, |Path(path)| path.ends_with("/snapshot"));
        let bucket = if snapshot {
            &state.peer_snapshot_limit
        } else {
            &state.peer_limit
        };
        if !bucket.allow(owner.user.id, std::time::Instant::now()) {
            return Err((
                [(header::RETRY_AFTER, retry_after())],
                json_response(
                    StatusCode::TOO_MANY_REQUESTS,
                    json!({"code":"rate_limited"}),
                ),
            )
                .into_response());
        }
        let Path(path) = path.map_err(IntoResponse::into_response)?;
        Ok(Self(owner, path))
    }
}
