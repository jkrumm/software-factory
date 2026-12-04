import { defineControlKind } from 'basalt-ui/controls'
import { Select } from 'basalt-ui/ui/select'

/**
 * A pick list for a filter whose choices come from the data (a project, an origin), so the field behind it is a string:
 * the built-in forms draw a string as a text box. An empty value is "All".
 */
export const pick = defineControlKind<string>({
  id: 'pick',
  render: (binding, { label, options, size, className }) => (
    <Select
      aria-label={label}
      size={size}
      className={className}
      options={[...(options ?? [])]}
      value={binding.value}
      onValueChange={(next) => {
        if (next !== null) binding.onValueChange(next)
      }}
    />
  ),
})
