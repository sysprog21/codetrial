//! Who is asking: the signed session cookie, the account it names, and the
//! extractor a handler takes to run only for a signed-in owner. Below the
//! sign-in routes in `auth`, which set the cookie; everything that needs an
//! account reads it from here.

use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{Uri, header};
use axum::response::Response;

use crate::accounts::{Accounts, SignedInUser, blocking, session_user};

use super::{AppState, server_error, unauthorized_response};

pub(crate) const SESSION_COOKIE: &str = "codetrial_session";

/// The signed-in owner of whatever the route addresses.
///
/// Twelve handlers opened with the same four lines resolving this and
/// returning early. As a parameter the check is part of the signature, so a
/// handler either asks for an owner and runs after one was established, or it
/// has no account to act on. Rejections are the responses those twelve copies
/// already returned.
#[derive(Clone)]
pub(crate) struct Owner {
    pub(crate) accounts: Arc<Accounts>,
    pub(crate) user: SignedInUser,
}

impl FromRequestParts<AppState> for Owner {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // Without a database there is no session to read, and that is not a
        // signed-out caller: `accounts_error` says which problem it is.
        let Some(accounts) = state.accounts.clone() else {
            return Err(state.accounts_error());
        };
        let user = signed_in(state, &parts.headers)
            .await?
            .ok_or_else(unauthorized_response)?;
        Ok(Self { accounts, user })
    }
}

/// Who the request's session cookie names, `None` for a visitor who is not
/// signed in, or the refusal a lookup that failed answers with.
#[expect(
    clippy::result_large_err,
    reason = "the error is the response sent to the client"
)]
pub(crate) async fn signed_in(
    state: &AppState,
    headers: &header::HeaderMap,
) -> Result<Option<SignedInUser>, Response> {
    current_user(state, headers)
        .await
        .map_err(|_| server_error("Could not read account session."))
}

pub(crate) async fn current_user(
    state: &AppState,
    headers: &header::HeaderMap,
) -> rusqlite::Result<Option<SignedInUser>> {
    let Some((accounts, login)) = state.accounts_and_login() else {
        return Ok(None);
    };
    let Some(session_id) = verified_cookie(headers, SESSION_COOKIE, &login.session_secret) else {
        return Ok(None);
    };

    // No caller tells the client more than that the lookup failed, so the cause
    // is only recorded here: a locked or corrupt database otherwise fails all
    // signed-in traffic with nothing for the operator to read.
    blocking(move || session_user(&accounts, &session_id))
        .await
        .inspect_err(|error| eprintln!("account session lookup failed: {error}"))
}

/// Whether the browser says the request came from this site or from no page at
/// all (a typed address, a bookmark). `None` where it says nothing: an older
/// browser, a client that is not one, or a plain-HTTP origin other than
/// loopback, which browsers send no `Sec-Fetch-Site` to.
pub(crate) fn fetched_from_this_site(headers: &header::HeaderMap) -> Option<bool> {
    let site = headers.get("sec-fetch-site")?.to_str().ok()?;
    Some(matches!(site, "same-origin" | "none"))
}

/// Whether the request's `Origin` names the host and port it was sent to,
/// `https` in production. False without an `Origin`. The scheme is otherwise
/// taken as given, since a proxy that ends TLS hides the one the page used.
pub(crate) fn origin_is_this_server(
    headers: &header::HeaderMap,
    uri: &Uri,
    production: bool,
) -> bool {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| reqwest::Url::parse(v).ok());
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .or_else(|| uri.authority().map(|authority| authority.as_str()));
    origin.as_ref().is_some_and(|o| {
        let expected =
            host.and_then(|host| reqwest::Url::parse(&format!("{}://{host}", o.scheme())).ok());
        o.username().is_empty()
            && o.password().is_none()
            && o.path() == "/"
            && o.query().is_none()
            && o.fragment().is_none()
            && ["http", "https"].contains(&o.scheme())
            && (!production || o.scheme() == "https")
            && expected.is_some_and(|expected| {
                expected.username().is_empty()
                    && expected.password().is_none()
                    && expected.origin() == o.origin()
            })
    })
}

pub(crate) fn verified_cookie_value(name: &str, value: &str, secret: &str) -> Option<String> {
    let (payload, signature) = value.rsplit_once('.')?;
    crate::token::verify_hs256(secret, &format!("{name}={payload}"), signature)
        .then(|| payload.to_string())
}

/// The payload of cookie `name`, if it is present and signed for that name.
pub(crate) fn verified_cookie(
    headers: &header::HeaderMap,
    name: &str,
    secret: &str,
) -> Option<String> {
    verified_cookie_value(name, &cookie_value(headers, name)?, secret)
}

pub(crate) fn cookie_value(headers: &header::HeaderMap, name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .map(str::trim)
        .find_map(|part| part.strip_prefix(&prefix).map(str::to_string))
}
