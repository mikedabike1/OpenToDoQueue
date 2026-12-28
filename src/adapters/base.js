/**
 * Base contract for Project Harness Source-of-Truth adapters.
 *
 * Every adapter normalizes work items into the unified Project Harness model:
 * - title       (string)
 * - description (string)
 * - assignee    (string)
 * - status      (enum: feature/pbi -> backlog|planned|in_progress|review|done;
 *                      task        -> todo|in_planning|implementation|ready_for_review|blocked|done)
 * - team        (string)
 * - iteration   (string — sprint or iteration name)
 * - priority    (enum: low|medium|high|critical)
 */
/**
 * @typedef {Object} AdapterMetadata
 * @property {string} type
 * @property {string} label
 * @property {boolean} configured
 * @property {Object} capabilities
 * @property {Record<string, any>} [extra]
 */

/** Loosely-typed unified work item payload. */
/** @typedef {Record<string, any>} WorkItem */

export class SourceOfTruthAdapter {
  /**
   * @param {{ type?: string, label?: string, configured?: boolean }} [options]
   */
  constructor({ type, label, configured = true } = {}) {
    this.type = type;
    this.label = label;
    this.configured = configured;
  }

  /** @returns {Record<string, any>} */
  getMetadata() {
    return {
      type: this.type,
      label: this.label,
      configured: this.configured,
      capabilities: {
        create: true,
        update: true,
        delete: true,
        optionSearch: true,
        fields: ['title', 'description', 'assignee', 'status', 'team', 'iteration'],
        optionFields: ['assignee', 'team', 'iteration', 'status', 'priority'],
      },
    };
  }

  /**
   * @param {{ field?: string, query?: string, kind?: string, id?: string }} [_params]
   * @returns {Promise<any>}
   */
  async searchOptions({ field } = {}) {
    throw new Error(`${this.constructor.name} must implement searchOptions(${field})`);
  }

  /**
   * @param {Record<string, any>} [_filters]
   * @returns {Promise<any>}
   */
  async getTree(_filters) {
    throw new Error(`${this.constructor.name} must implement getTree()`);
  }

  /** @returns {Promise<any>} */
  async listFeatures() {
    throw new Error(`${this.constructor.name} must implement listFeatures()`);
  }

  /**
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async getFeature(_id) {
    throw new Error(`${this.constructor.name} must implement getFeature()`);
  }

  /**
   * @param {WorkItem} _data
   * @returns {Promise<any>}
   */
  async createFeature(_data) {
    throw new Error(`${this.constructor.name} must implement createFeature()`);
  }

  /**
   * @param {any} _id
   * @param {WorkItem} _data
   * @returns {Promise<any>}
   */
  async updateFeature(_id, _data) {
    throw new Error(`${this.constructor.name} must implement updateFeature()`);
  }

  /**
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async deleteFeature(_id) {
    throw new Error(`${this.constructor.name} must implement deleteFeature()`);
  }

  /**
   * @param {{ featureId?: any }} [_options]
   * @returns {Promise<any>}
   */
  async listPbis(_options) {
    throw new Error(`${this.constructor.name} must implement listPbis()`);
  }

  /**
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async getPbi(_id) {
    throw new Error(`${this.constructor.name} must implement getPbi()`);
  }

  /**
   * @param {WorkItem} _data
   * @returns {Promise<any>}
   */
  async createPbi(_data) {
    throw new Error(`${this.constructor.name} must implement createPbi()`);
  }

  /**
   * @param {any} _id
   * @param {WorkItem} _data
   * @returns {Promise<any>}
   */
  async updatePbi(_id, _data) {
    throw new Error(`${this.constructor.name} must implement updatePbi()`);
  }

  /**
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async deletePbi(_id) {
    throw new Error(`${this.constructor.name} must implement deletePbi()`);
  }

  /**
   * @param {{ pbiId?: any }} [_options]
   * @returns {Promise<any>}
   */
  async listTasks(_options) {
    throw new Error(`${this.constructor.name} must implement listTasks()`);
  }

  /**
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async getTask(_id) {
    throw new Error(`${this.constructor.name} must implement getTask()`);
  }

  /**
   * @param {WorkItem} _data
   * @returns {Promise<any>}
   */
  async createTask(_data) {
    throw new Error(`${this.constructor.name} must implement createTask()`);
  }

  /**
   * @param {any} _id
   * @param {WorkItem} _data
   * @returns {Promise<any>}
   */
  async updateTask(_id, _data) {
    throw new Error(`${this.constructor.name} must implement updateTask()`);
  }

  /**
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async deleteTask(_id) {
    throw new Error(`${this.constructor.name} must implement deleteTask()`);
  }

  /**
   * @param {any} _kind
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async listComments(_kind, _id) {
    return [];
  }

  /**
   * @param {any} _kind
   * @param {any} _id
   * @param {any} _body
   * @returns {Promise<any>}
   */
  async addComment(_kind, _id, _body) {
    throw new Error(`${this.constructor.name} does not support adding comments.`);
  }

  /**
   * @param {any} _kind
   * @param {any} _id
   * @returns {Promise<any>}
   */
  async listIssueLinks(_kind, _id) {
    return [];
  }

  /**
   * @param {any} _kind
   * @param {any} _id
   * @param {any} _data
   * @returns {Promise<any>}
   */
  async addIssueLink(_kind, _id, _data) {
    throw new Error(`${this.constructor.name} does not support creating issue links.`);
  }

  /**
   * @param {any} _kind
   * @param {any} _id
   * @param {any} _linkId
   * @returns {Promise<any>}
   */
  async removeIssueLink(_kind, _id, _linkId) {
    throw new Error(`${this.constructor.name} does not support deleting issue links.`);
  }

  async close() {
    // Optional cleanup hook
  }
}
