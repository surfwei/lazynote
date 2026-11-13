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
 * @property {string|null} [collectedTitle] Actual public or explicitly supplied bookmark title; null when only the URL is known.
 * @property {string | null} collectedContent Public body written by the last archive.
 * @property {string | null} collectionError Public-body failure written by the last archive.
 * @property {ResourceType} [resourceType] Bookmark resource kind, independent of topic tags.
 * @property {string|null} [description] Public description retained without AI rewriting.
 * @property {string|null} [siteName] Public source site name.
 * @property {string|null} [author] Public author or video creator.
 * @property {string|null} [resolvedUrl] Final validated redirect destination.
 * @property {'saved'|'error'} [metadataStatus] Metadata availability independent of body and tags.
 * @property {string|null} [metadataError] Metadata-fetch failure, if any.
 * @property {CollectionStatus} [collectionStatus] Frozen article-body availability.
 * @property {TagStatus} [tagStatus] Frozen topic-classification outcome.
 * @property {string|null} [tagError] Frozen classification diagnostic, independent of collection errors.
 * @property {string} [createdAt] Task's original first-intake instant.
 * @property {string | null} [due] Task deadline retained independently of completion date.
 * @property {string | null} [completedAt] Task completion-observation instant.
 * @property {boolean} [completionKnown] Whether completion was observed after intake.
 */

/**
 * Internal index record with independent classification freshness and a frozen archive projection.
 * @typedef {NoteRecord & {hash: string; taggedHash: string | null; archived: ArchivedProjection | null; resourceTypeOverride?: ResourceType; pendingArchiveRevision?: string|null}} StoredRecord
 */

/**
 * Persisted version-two workspace index stored in .lazynote/state.json.
 * @typedef {object} State
 * @property {2} version Supported on-disk index version.
 * @property {string} timeZone IANA time zone captured when the workspace index is first created.
 * @property {Record<string, StoredRecord>} records Records keyed by their stable marker UUIDs.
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
 * @property {Tagger} [tagger] Topic classifier supporting Chinese topics and standard technical names, used only by explicit tag/link commands.
 * @property {Collector} [collector] Public resource inspector used only by explicit link commands.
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

/** Explicit workflow categories.
 * @typedef {'task' | 'article' | 'link'} RecordKind
 */

/** Classification lifecycle for the current source and collected-body revision.
 * @typedef {'pending' | 'tagged' | 'error'} TagStatus
 */

/** Local archival lifecycle, independent of classification success.
 * @typedef {'pending' | 'archived' | 'error'} ArchiveStatus
 */

/** Public article-body lifecycle; none means this resource intentionally has no downloaded article.
 * @typedef {'none' | 'pending' | 'saved' | 'error'} CollectionStatus
 */

/** Resource classification describes the destination, not its subject.
 * @typedef {'article'|'course'|'tool'|'video'|'unknown'} ResourceType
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
 * @property {string} date First-seen task/draft date or first successful link/article archival date.
 * @property {string[]} tags Last successfully assigned topic tags; source edits do not erase prior tags.
 * @property {TagStatus} tagStatus Topic-classification outcome, independent of metadata and article-body collection.
 * @property {string | null} tagError Latest classification failure; never a metadata or article-body error.
 * @property {ArchiveStatus} archiveStatus Whether the frozen archive matches current locally available material.
 * @property {string | null} archiveError Latest local archive failure, independent of tagging.
 * @property {string | null} archivePath Workspace-relative generated archive destination, retained after source removal.
 * @property {string | null} url Original normalized bookmark URL, or a source-discovered URL for other records.
 * @property {string | null} collectedTitle Public or explicitly user-supplied bookmark title; null when unavailable.
 * @property {string | null} collectedContent Last successfully collected public article Markdown, preserving source structure without AI rewriting.
 * @property {CollectionStatus} collectionStatus Whether the current URL has no collection, awaits collection, is saved, or failed.
 * @property {string | null} collectionError Latest public-body collection failure for the current URL.
 * @property {ResourceType} [resourceType] Bookmark kind; unknown means explicitly unclassified.
 * @property {string|null} [description] Verbatim public resource description.
 * @property {string|null} [siteName] Public site or platform name.
 * @property {string|null} [author] Public author or video creator.
 * @property {string|null} [resolvedUrl] Final validated public redirect URL.
 * @property {'saved'|'error'} [metadataStatus] Whether useful metadata was obtained.
 * @property {string|null} [metadataError] Why only the URL could be retained.
 * @property {boolean} done Whether a task source begins with a checked Markdown checkbox; false for other kinds.
 * @property {string | null} due Valid task heading date; null for unscheduled or non-task records.
 * @property {string | null} [completedAt] Completion observation instant, never a task's due date.
 * @property {boolean} [completionKnown] False when the task was already complete at first observation.
 * @property {string | null} [archivedAt] First successful archival instant.
 */

/**
 * One fixed Markdown entry document included with the readonly workspace snapshot.
 * @typedef {object} SourceDocument
 * @property {string} path Workspace-relative fixed entry path, todos.md or links.md.
 * @property {string} label Human-readable entry label shown by the client.
 * @property {string} content Complete current source Markdown including persisted identity markers.
 * @property {string} revision SHA-256 digest of this complete document content.
 */

/**
 * Consistent readonly workspace view; reading never performs workflow operations.
 * @typedef {object} WorkspaceSnapshot
 * @property {NoteRecord[]} records Public records ordered newest first by their first-seen timestamps.
 * @property {SourceDocument[]} sources Current todos and links entry documents in fixed order.
 * @property {string[]} tags Unique assigned topic tags sorted using Chinese locale collation.
 * @property {string} timeZone Persisted IANA time zone used for first-seen calendar dates.
 * @property {boolean} modelConfigured Whether complete valid model settings are available, without revealing credentials.
 */

/**
 * Outcome of an explicit workflow pass; required-stage failures never count as successful bookmarks.
 * @typedef {object} OperationReport
 * @property {number} processed Number of records successfully handled by the requested stage.
 * @property {number} skipped Number of records already fresh for that stage or unavailable in sources.
 * @property {number} failed Number of records whose requested stage failed.
 * @property {{id: string; title: string; message: string}[]} errors Stable record identities, display titles, and safe failure messages.
 */

/**
 * Public resource inspection; absent metadata or article text is an explicit partial outcome.
 * @typedef {object} CollectedResource
 * @property {string} url Final validated public URL after redirects, or the checked original when fetching fails.
 * @property {ResourceType} resourceType Confident resource classification, otherwise unknown.
 * @property {string|null} title Actual public title, never an invented hostname label.
 * @property {string|null} description Actual public description without generated prose.
 * @property {string|null} siteName Public platform or site name.
 * @property {string|null} author Public author or creator.
 * @property {string|null} content Complete readable article as structured Markdown; null for metadata-only resources.
 * @property {string|null} metadataError Page-metadata failure, independent of body availability.
 * @property {string|null} collectionError Article-body extraction failure; null for non-articles.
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
 * @returns {Promise<string[]>} Unique validated topic tags, including standard technical names.
 */

/**
 * Inspect a public bookmark without traversing a course, downloading videos, or bypassing access controls.
 * @callback Collector
 * @param {string} url Public HTTP(S) resource URL.
 * @param {{resourceType?:ResourceType,metadataOnly?:boolean}} [options] Explicit local type correction and metadata-only refresh of an already saved article.
 * @returns {Promise<CollectedResource>} Metadata and independent optional article-body result.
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
