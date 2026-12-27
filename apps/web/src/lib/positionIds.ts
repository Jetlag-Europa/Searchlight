/** Numbers positions, equal ones alike: quicker to compare and look up than their text. */
export function positionIds(): (position: readonly number[]) => number {
  // For each x, the y and number of every position there. Few share their x.
  const columns = new Map<number, number[]>();
  let count = 0;
  return (position) => {
    const y = position[1];
    let column = columns.get(position[0]);
    if (!column) columns.set(position[0], (column = []));
    for (let i = 0; i < column.length; i += 2) if (column[i] === y) return column[i + 1];
    column.push(y, count);
    return count++;
  };
}
