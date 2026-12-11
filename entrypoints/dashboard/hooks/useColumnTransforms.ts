import type { ColumnTransform, FieldDef } from '../../../shared/types';

export function appendColumnTransform(field: FieldDef, transform: ColumnTransform): ColumnTransform[] {
  return [...(field.transforms ?? []), transform];
}

export function removeColumnTransformAt(field: FieldDef, index: number): ColumnTransform[] {
  return (field.transforms ?? []).filter((_, idx) => idx !== index);
}

export function moveColumnTransform(
  field: FieldDef,
  fromIndex: number,
  toIndex: number
): ColumnTransform[] {
  const list = [...(field.transforms ?? [])];
  if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length) {
    return list;
  }
  const [item] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, item);
  return list;
}
