// Unicode names have different rules for the first and remaining characters.
export const IDENTIFIER_START = /[$_\p{ID_Start}]/u;
export const IDENTIFIER_PART = /[$_\u200c\u200d\p{ID_Continue}]/u;
