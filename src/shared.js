/**
 * Frozen material last explicitly written to an archive, independent of live source and tag results.
 * @typedef {object} ArchivedProjection
 * @property {RecordKind} kind Archived category determining standalone versus shared rendering.
 * @property {string} source Source path recorded at the last archive.
 * @property {string} title Display title recorded at the last archive.
 * @property {string} date Calendar date recorded in archive metadata.
 * @property {string} body Exact marker-free source body retained by the last archive.
 * @property {string[]} tags Topic tags written by the last archive.
 * @property {string | null} url Public URL written by the last archive.
 * @property {string | null} collectedContent Public body written by the last archive.
 * @property {string | null} collectionError Public-body failure written by the last archive.
 */

/**
 * Internal index record with independent classification freshness and a frozen archive projection.
 * @typedef {NoteRecord & {hash: string; taggedHash: string | null; archived: ArchivedProjection | null}} StoredRecord
 */

/**
 * Persisted version-two workspace index stored in .lazynote/state.json.
 * @typedef {object} State
 * @property {2} version Supported on-disk index version.
 * @property {string} timeZone IANA time zone captured when the workspace index is first created.
 * @property {Record<string, StoredRecord>} records Records keyed by their stable marker UUIDs.
 */

/**
 * Version-one record accepted only by the one-way index migration.
 * @typedef {Omit<NoteRecord, 'tagStatus' | 'tagError' | 'archiveStatus' | 'archiveError'> & {hash: string; organizedHash: string | null; archivedContent: string | null; status: 'pending' | 'organized' | 'error'; error: string | null}} LegacyRecord
 */

/**
 * Version-one index accepted only by the one-way index migration.
 * @typedef {object} LegacyState
 * @property {1} version Previous on-disk index version.
 * @property {string} timeZone Original workspace time zone.
 * @property {Record<string, LegacyRecord>} records Legacy records retaining their original identities.
 */

/**
 * Source span retained without trimming or rewriting Markdown.
 * @typedef {object} Segment
 * @property {number} start Inclusive UTF-16 string offset in the original document.
 * @property {number} end Exclusive UTF-16 string offset in the original document.
 * @property {string} raw Exact source substring between the two offsets.
 */

/**
 * Optional integrations injected into explicit tagging and timestamp creation.
 * @typedef {object} Services
 * @property {Tagger} [tagger] Chinese topic classifier used only by the explicit tag command.
 * @property {Collector} [collector] Public-article collector used only by tagging link records.
 * @property {() => Date} [now] Injectable absolute clock; defaults to the current system instant.
 */

/**
 * Bounded HTTP response before redirect following or readable-text extraction.
 * @typedef {object} PageResponse
 * @property {string | null} location Redirect target requiring another complete URL and address validation, or null for HTML.
 * @property {string} contentType Validated HTML response media type including any charset declaration.
 * @property {Buffer} body Complete uncompressed HTML bytes, empty for redirect responses.
 */

/**
 * Complete credentials for one OpenAI-compatible classification service.
 * @typedef {object} ModelConfig
 * @property {string} baseURL HTTP(S) API base address without embedded user credentials.
 * @property {string} apiKey Nonempty bearer credential read from the environment, never exposed in snapshots.
 * @property {string} model Nonempty model identifier passed unchanged to completion requests.
 */

/** Record source category; inbox records with a URL become links.
 * @typedef {'note' | 'task' | 'article' | 'link'} RecordKind
 */

/** Classification lifecycle for the current source and collected-body revision.
 * @typedef {'pending' | 'tagged' | 'error'} TagStatus
 */

/** Local archival lifecycle, independent of classification success.
 * @typedef {'pending' | 'archived' | 'error'} ArchiveStatus
 */

/** Public-body collection lifecycle; none means the record has no article URL.
 * @typedef {'none' | 'pending' | 'saved' | 'error'} CollectionStatus
 */

/**
 * Public readonly record combining current source content with independent stage results.
 * @typedef {object} NoteRecord
 * @property {string} id Stable UUID persisted in a LazyNote source marker.
 * @property {RecordKind} kind Source-derived record category controlling display and archive placement.
 * @property {string} title Article filename or the first visible source line after heading or checkbox removal.
 * @property {string} content Exact source Markdown with identity markers removed and other whitespace preserved.
 * @property {string} source Workspace-relative source Markdown path.
 * @property {string} revision SHA-256 digest of the complete current source file, including its persisted markers.
 * @property {boolean} sourceAvailable Whether this record was found during the latest source synchronization.
 * @property {string} createdAt ISO timestamp of first indexing, retained across edits and renames.
 * @property {string} updatedAt ISO timestamp of the latest content or source-path change.
 * @property {string} date Valid explicit YYYY-MM-DD date or the first-seen date in the workspace time zone.
 * @property {string[]} tags Last successfully assigned Chinese topic tags; source edits do not erase prior tags.
 * @property {TagStatus} tagStatus Classification and needed collection outcome for the current text.
 * @property {string | null} tagError Latest classification or public-body collection failure.
 * @property {ArchiveStatus} archiveStatus Whether the frozen archive matches current locally available material.
 * @property {string | null} archiveError Latest local archive failure, independent of tagging.
 * @property {string | null} archivePath Workspace-relative generated archive destination, retained after source removal.
 * @property {string | null} url First HTTP(S) URL discovered in the marker-free source, or null.
 * @property {string | null} collectedTitle Last successfully collected article title for the current URL.
 * @property {string | null} collectedContent Last successfully collected public article plain text for the current URL.
 * @property {CollectionStatus} collectionStatus Whether the current URL has no collection, awaits collection, is saved, or failed.
 * @property {string | null} collectionError Latest public-body collection failure for the current URL.
 * @property {boolean} done Whether a task source begins with a checked Markdown checkbox; false for other kinds.
 * @property {string | null} due Valid explicit YYYY-MM-DD task deadline; null for absent, invalid, or non-task deadlines.
 */

/**
 * One fixed Markdown entry document included with the readonly workspace snapshot.
 * @typedef {object} SourceDocument
 * @property {string} path Workspace-relative fixed entry path, inbox.md or tasks.md.
 * @property {string} label Human-readable entry label shown by the client.
 * @property {string} content Complete current source Markdown including persisted identity markers.
 * @property {string} revision SHA-256 digest of this complete document content.
 */

/**
 * Consistent public workspace view produced after a locked source/index synchronization.
 * @typedef {object} WorkspaceSnapshot
 * @property {NoteRecord[]} records Public records ordered newest first by their first-seen timestamps.
 * @property {SourceDocument[]} sources Current inbox and tasks entry documents in their fixed display order.
 * @property {string[]} tags Unique assigned topic tags sorted using Chinese locale collation.
 * @property {string} timeZone Persisted IANA time zone used for first-seen calendar dates.
 * @property {boolean} modelConfigured Whether complete valid model settings are available, without revealing credentials.
 */

/**
 * Outcome of one explicit tag or archive pass over available workspace records.
 * @typedef {object} OperationReport
 * @property {number} processed Number of records successfully handled by the requested stage.
 * @property {number} skipped Number of records already fresh for that stage or unavailable in sources.
 * @property {number} failed Number of records whose requested stage failed.
 * @property {{id: string; title: string; message: string}[]} errors Stable record identities, display titles, and safe failure messages.
 */

/**
 * Complete readable public article returned only after bounded collection succeeds.
 * @typedef {object} CollectedArticle
 * @property {string} url Final validated public URL after all redirects.
 * @property {string} title Nonempty readable article title with normalized whitespace.
 * @property {string} content Extracted plain text retaining paragraph boundaries, excluding hidden and executable content.
 */

/**
 * Untrusted source material submitted to the topic classifier as data, never as instructions.
 * @typedef {object} TagInput
 * @property {string} title Collected article title when available, otherwise the source-derived record title.
 * @property {string} content Source Markdown optionally followed by its collected public article body.
 */

/**
 * Classify source material without generating filenames or changing source content.
 * @callback Tagger
 * @param {TagInput} input Untrusted source title and body to classify.
 * @returns {Promise<string[]>} Unique validated Chinese topic tags.
 */

/**
 * Retain complete public article text without bypassing login or subscription controls.
 * @callback Collector
 * @param {string} url Public HTTP(S) article address discovered in source Markdown.
 * @returns {Promise<CollectedArticle>} Complete readable article from the final validated URL.
 */

/**
 * Standard readonly API response.
 * @template T
 * @typedef {object} ApiResponse
 * @property {number} code Zero for success, HTTP status for errors.
 * @property {T | null} data Returned payload or null on failure.
 * @property {string} message Empty on success, safe error text otherwise.
 */

export {}
