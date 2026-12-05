export interface LocationView {
  id: string;
  title: string;
  /** #708: the `?locations=` link key; undefined — studio without a key. */
  shortTitle?: string;
  address: string;
}
