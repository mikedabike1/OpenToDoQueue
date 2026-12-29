import { ALLOWED_OPTION_FIELDS, UNIFIED_WORK_ITEM_FIELDS } from '../work-items.js';

/**
 * Base contract for Project Harness Source-of-Truth adapters.
 *
 * Every adapter satisfies a narrow, kind-parameterized interface over the unified
 * Work Item model (`feature`, `pbi`, `task`).
 *
 * @typedef {'feature' | 'pbi' | 'task'} WorkItemKind
 * @typedef {Record<string, any>} WorkItem
 * @typedef {Record<string, any>} WorkflowActions
 */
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
        fields: [...UNIFIED_WORK_ITEM_FIELDS],
        optionFields: [...ALLOWED_OPTION_FIELDS],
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

  /**
   * @param {WorkItemKind} _kind
   * @param {Record<string, any>} [_options]
   * @returns {Promise<WorkItem[]>}
   */
  async listItems(_kind, _options = {}) {
    throw new Error(`${this.constructor.name} must implement listItems()`);
  }

  /**
   * @param {WorkItemKind} _kind
   * @param {any} _id
   * @returns {Promise<WorkItem>}
   */
  async getItem(_kind, _id) {
    throw new Error(`${this.constructor.name} must implement getItem()`);
  }

  /**
   * @param {WorkItemKind} _kind
   * @param {WorkItem} _fields
   * @param {WorkflowActions} [_actions]
   * @returns {Promise<WorkItem>}
   */
  async createItem(_kind, _fields, _actions = {}) {
    throw new Error(`${this.constructor.name} must implement createItem()`);
  }

  /**
   * @param {WorkItemKind} _kind
   * @param {any} _id
   * @param {WorkItem} _fields
   * @param {WorkflowActions} [_actions]
   * @returns {Promise<WorkItem>}
   */
  async updateItem(_kind, _id, _fields, _actions = {}) {
    throw new Error(`${this.constructor.name} must implement updateItem()`);
  }

  /**
   * @param {WorkItemKind} _kind
   * @param {any} _id
   * @returns {Promise<{ deleted: boolean, id: any }>}
   */
  async deleteItem(_kind, _id) {
    throw new Error(`${this.constructor.name} must implement deleteItem()`);
  }

  /**
   * @param {WorkItemKind | string} _kind
   * @param {any} _id
   * @returns {Promise<any[]>}
   */
  async listComments(_kind, _id) {
    return [];
  }

  /**
   * @param {WorkItemKind | string} _kind
   * @param {any} _id
   * @param {any} _body
   * @returns {Promise<any>}
   */
  async addComment(_kind, _id, _body) {
    throw new Error(`${this.constructor.name} does not support adding comments.`);
  }

  /**
   * @param {WorkItemKind | string} _kind
   * @param {any} _id
   * @returns {Promise<any[]>}
   */
  async listIssueLinks(_kind, _id) {
    return [];
  }

  /**
   * @param {WorkItemKind | string} _kind
   * @param {any} _id
   * @param {any} _data
   * @returns {Promise<any>}
   */
  async addIssueLink(_kind, _id, _data) {
    throw new Error(`${this.constructor.name} does not support creating issue links.`);
  }

  /**
   * @param {WorkItemKind | string} _kind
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
