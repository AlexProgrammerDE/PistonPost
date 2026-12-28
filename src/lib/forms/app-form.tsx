"use client"

import { createFormHook, createFormHookContexts } from "@tanstack/react-form"
import { Plus, Tag, type LucideIcon } from "lucide-react"
import { Suspense, useState, type ComponentProps, type ReactNode } from "react"

import { CharacterCount } from "@/components/CharacterCount"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxChip, ComboboxChips, ComboboxChipsInput } from "@/components/ui/combobox"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { MAX_TAGS_PER_POST } from "@/domain/validation"
import { lazyNamed } from "@/lib/lazy-named"
import { cn } from "@/lib/utils"

import { addTagInputValues } from "./tag-input-state"

const MarkdownEditor = lazyNamed(
  () => import("@/components/MarkdownEditor"),
  (module) => module.MarkdownEditor,
)

const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts()

type FieldChromeProps = {
  label: string
  description?: string
}

function errorMessages(errors: unknown[]) {
  return errors.flatMap((error) => {
    if (typeof error === "string") return [{ message: error }]
    if (error && typeof error === "object" && "message" in error) {
      const message = Reflect.get(error, "message")
      return typeof message === "string" ? [{ message }] : []
    }
    return []
  })
}

/**
 * Ids that tie a field's description and error to its control, so a screen reader reads why a
 * field is invalid when focus moves to it, not only that it is.
 */
function fieldDescriptionIds(name: string, hasDescription: boolean, invalid: boolean) {
  const descriptionId = hasDescription ? `${name}-description` : undefined
  const errorId = `${name}-error`
  const describedBy = [descriptionId, invalid ? errorId : undefined].filter(Boolean).join(" ")
  return { descriptionId, errorId, describedBy: describedBy || undefined }
}

function TextField({
  label,
  description,
  ...props
}: FieldChromeProps & Omit<ComponentProps<typeof Input>, "value" | "onChange" | "onBlur">) {
  const field = useFieldContext<string>()
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <Input
        id={field.name}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => {
          field.handleChange(event.currentTarget.value)
        }}
        aria-invalid={invalid}
        aria-describedby={ids.describedBy}
        {...props}
      />
      {description ? (
        <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
      ) : null}
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </Field>
  )
}

function TextareaField({
  label,
  description,
  ...props
}: FieldChromeProps & Omit<ComponentProps<typeof Textarea>, "value" | "onChange" | "onBlur">) {
  const field = useFieldContext<string>()
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <Textarea
        id={field.name}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => {
          field.handleChange(event.currentTarget.value)
        }}
        aria-invalid={invalid}
        aria-describedby={ids.describedBy}
        {...props}
      />
      {description ? (
        <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
      ) : null}
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </Field>
  )
}

function BoundedTextareaField({
  label,
  description,
  className,
  disabled,
  maxLength,
  ...props
}: FieldChromeProps &
  Omit<ComponentProps<typeof InputGroupTextarea>, "value" | "onChange" | "onBlur" | "maxLength"> & {
    maxLength: number
  }) {
  const field = useFieldContext<string>()
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)

  return (
    <Field data-invalid={invalid} data-disabled={disabled || undefined}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <InputGroup data-disabled={disabled || undefined}>
        <InputGroupTextarea
          id={field.name}
          name={field.name}
          value={field.state.value}
          maxLength={maxLength}
          disabled={disabled}
          onBlur={field.handleBlur}
          onChange={(event) => {
            field.handleChange(event.currentTarget.value)
          }}
          aria-describedby={ids.describedBy}
          aria-invalid={invalid}
          className={cn("resize-y", className)}
          {...props}
        />
        <InputGroupAddon align="block-end" bordered className="justify-end">
          <CharacterCount length={field.state.value.length} maxLength={maxLength} />
        </InputGroupAddon>
      </InputGroup>
      {description ? (
        <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
      ) : null}
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </Field>
  )
}

function ComposerTextareaField({
  label,
  description,
  actions,
  className,
  maxLength,
  ...props
}: FieldChromeProps &
  Omit<ComponentProps<typeof InputGroupTextarea>, "value" | "onChange" | "onBlur"> & {
    actions: ReactNode
  }) {
  const field = useFieldContext<string>()
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupTextarea
          id={field.name}
          name={field.name}
          value={field.state.value}
          maxLength={maxLength}
          onBlur={field.handleBlur}
          onChange={(event) => {
            field.handleChange(event.currentTarget.value)
          }}
          aria-describedby={ids.describedBy}
          aria-invalid={invalid}
          className={cn("min-h-24 resize-y", className)}
          {...props}
        />
        <InputGroupAddon align="block-end" bordered className="flex-wrap justify-end">
          {description ? (
            <InputGroupText id={ids.descriptionId} size="sm" className="mr-auto whitespace-normal">
              {description}
            </InputGroupText>
          ) : null}
          {typeof maxLength === "number" ? (
            <CharacterCount length={field.state.value.length} maxLength={maxLength} />
          ) : null}
          {actions}
        </InputGroupAddon>
      </InputGroup>
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </Field>
  )
}

function MarkdownField({
  label,
  description,
  maxLength,
}: FieldChromeProps & { maxLength: number }) {
  const field = useFieldContext<string>()
  const [editorMode, setEditorMode] = useState("write")
  const [focusRequested, setFocusRequested] = useState(false)
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)

  return (
    <Field
      data-invalid={invalid}
      tabIndex={-1}
      aria-labelledby={`${field.name}-label`}
      aria-describedby={ids.describedBy}
      onFocus={(event) => {
        if (event.target !== event.currentTarget) return
        setEditorMode("write")
        setFocusRequested(true)
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) setFocusRequested(false)
      }}
    >
      <FieldLabel id={`${field.name}-label`} htmlFor={field.name}>
        {label}
      </FieldLabel>
      <Suspense fallback={<Skeleton className="min-h-64 w-full" />}>
        <MarkdownEditor
          focusRequested={focusRequested}
          mode={editorMode}
          onModeChange={setEditorMode}
          id={field.name}
          name={field.name}
          value={field.state.value}
          maxLength={maxLength}
          aria-invalid={invalid}
          aria-describedby={ids.describedBy}
          onBlur={field.handleBlur}
          onValueChange={field.handleChange}
        />
      </Suspense>
      {description ? (
        <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
      ) : null}
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </Field>
  )
}

type FieldOption = {
  icon?: LucideIcon
  label: string
  value: string
}

type SelectFieldProps = FieldChromeProps & {
  options: readonly FieldOption[]
}

function SelectField({ label, description, options }: SelectFieldProps) {
  const field = useFieldContext<string>()
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const selectedOption = options.find((option) => option.value === field.state.value)
  const SelectedIcon = selectedOption?.icon
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <Select
        items={options}
        value={field.state.value}
        onValueChange={(value) => {
          field.handleChange(value ?? "")
        }}
      >
        <SelectTrigger
          id={field.name}
          className="w-full"
          aria-invalid={invalid}
          aria-describedby={ids.describedBy}
        >
          <SelectValue>
            {selectedOption ? (
              <>
                {SelectedIcon ? <SelectedIcon aria-hidden="true" /> : null}
                {selectedOption.label}
              </>
            ) : null}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => {
              const OptionIcon = option.icon
              return (
                <SelectItem key={option.value} value={option.value}>
                  {OptionIcon ? <OptionIcon aria-hidden="true" /> : null}
                  {option.label}
                </SelectItem>
              )
            })}
          </SelectGroup>
        </SelectContent>
      </Select>
      {description ? (
        <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
      ) : null}
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </Field>
  )
}

/**
 * One-of-several choice shown as radio cards, so the chosen option reads clearly at a glance.
 */
function ChoiceField({ label, description, options }: SelectFieldProps) {
  const field = useFieldContext<string>()
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)

  return (
    <FieldSet data-invalid={invalid}>
      <FieldLegend id={`${field.name}-label`} variant="label">
        {label}
      </FieldLegend>
      <RadioGroup
        value={field.state.value}
        onValueChange={(value) => {
          if (typeof value === "string") field.handleChange(value)
        }}
        className={options.length === 2 ? "grid-cols-2" : "grid-cols-3"}
        aria-labelledby={`${field.name}-label`}
        aria-describedby={ids.describedBy}
        aria-invalid={invalid}
      >
        {options.map((option) => {
          const OptionIcon = option.icon
          const id = `${field.name}-${option.value}`
          return (
            <FieldLabel key={option.value} htmlFor={id}>
              <Field orientation="horizontal">
                <RadioGroupItem id={id} value={option.value} aria-invalid={invalid} />
                <FieldTitle>
                  {/* FieldTitle does not size icons. Phones drop them so three cards fit in one row. */}
                  {OptionIcon ? (
                    <OptionIcon
                      aria-hidden="true"
                      className="hidden size-4 text-primary sm:block"
                    />
                  ) : null}
                  {option.label}
                </FieldTitle>
              </Field>
            </FieldLabel>
          )
        })}
      </RadioGroup>
      {description ? (
        <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
      ) : null}
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </FieldSet>
  )
}

function TagsField({ label, description }: FieldChromeProps) {
  const field = useFieldContext<string[]>()
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid
  const ids = fieldDescriptionIds(field.name, Boolean(description), invalid)
  const [draft, setDraft] = useState("")

  function commitTags(rawTags: string) {
    const next = addTagInputValues(field.state.value, rawTags)
    if (next.length !== field.state.value.length) field.handleChange(next)
    setDraft("")
  }

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={field.name}>{label}</FieldLabel>
      <Combobox
        multiple
        items={field.state.value}
        value={field.state.value}
        onValueChange={(value) => {
          field.handleChange(value)
        }}
        inputValue={draft}
        onInputValueChange={(value) => {
          if (/[,\n]/u.test(value)) {
            commitTags(value)
            return
          }
          setDraft(value)
        }}
      >
        <ComboboxChips aria-invalid={invalid}>
          <Tag aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          {field.state.value.map((tag) => (
            <ComboboxChip key={tag}>{tag}</ComboboxChip>
          ))}
          <ComboboxChipsInput
            aria-required={field.state.value.length === 0}
            id={field.name}
            name={field.name}
            autoComplete="off"
            aria-invalid={invalid}
            aria-describedby={ids.describedBy}
            placeholder={field.state.value.length === 0 ? "Try art…" : "Add another tag…"}
            onBlur={() => {
              commitTags(draft)
              field.handleBlur()
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== ",") return
              event.preventDefault()
              commitTags(draft)
            }}
          />
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!draft.trim() || field.state.value.length >= MAX_TAGS_PER_POST}
            onClick={() => {
              commitTags(draft)
            }}
          >
            <Plus aria-hidden="true" data-icon="inline-start" />
            Add
          </Button>
        </ComboboxChips>
      </Combobox>
      {description ? (
        <FieldDescription id={ids.descriptionId}>{description}</FieldDescription>
      ) : null}
      {invalid ? (
        <FieldError id={ids.errorId} errors={errorMessages(field.state.meta.errors)} />
      ) : null}
    </Field>
  )
}

function SubmitButton({ children, disabled, ...props }: ComponentProps<typeof Button>) {
  const form = useFormContext()

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <Button type="submit" disabled={isSubmitting || disabled} {...props}>
          {isSubmitting ? (
            <>
              <Spinner data-icon="inline-start" />
              Working…
            </>
          ) : (
            children
          )}
        </Button>
      )}
    </form.Subscribe>
  )
}

function SubmitInputGroupButton({
  children,
  disabled,
  ...props
}: ComponentProps<typeof InputGroupButton>) {
  const form = useFormContext()

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <InputGroupButton type="submit" disabled={isSubmitting || disabled} {...props}>
          {isSubmitting ? (
            <>
              <Spinner data-icon="inline-start" />
              Working…
            </>
          ) : (
            children
          )}
        </InputGroupButton>
      )}
    </form.Subscribe>
  )
}

export const { useAppForm, withFieldGroup, withForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: {
    TextField,
    TextareaField,
    BoundedTextareaField,
    ComposerTextareaField,
    MarkdownField,
    SelectField,
    ChoiceField,
    TagsField,
  },
  formComponents: { SubmitButton, SubmitInputGroupButton },
})
