// SPDX-License-Identifier: AGPL-3.0-only
// What a service page's panels need to link (1.1.0): its id and its cluster's, provided by the
// page and the queue's page, injected by the panels.
import { inject, type InjectionKey } from 'vue';

export interface ServicePageContext {
  appId: string;
  clusterId: string;
  /** The application page (1.6): an item or a tab opens in its drawer instead of a page. */
  openItem?: (tab: string, id: string) => void;
  /** Whether this page has a drawer for an item kind ("statement", "table"). */
  hasItem?: (tab: string) => boolean;
  openTab?: (tab: string) => void;
}
export const SERVICE_PAGE: InjectionKey<ServicePageContext> = Symbol('service-page');
export const useServicePage = () => inject(SERVICE_PAGE, { appId: '', clusterId: '' });
