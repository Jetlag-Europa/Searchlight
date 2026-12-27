/** Numbers positions, equal ones alike: quicker to compare and look up than their text. */
export function positionIds(): (position: readonly number[]) => number {
  const columns = new Map<number, Map<number, number>>();
  let count = 0;
  return ([x, y]) => {
    let column = columns.get(x);
    if (!column) columns.set(x, (column = new Map()));
    let id = column.get(y);
    if (id === undefined) column.set(y, (id = count++));
    return id;
  };
}
