import { useEffect, useRef, type ReactNode } from 'react'
import type { Locale } from '../i18n'
import { translateUiText, translateWeatherLabel } from './messages'

const sourceText = new WeakMap<Text, string>()
const sourceAttributes = new WeakMap<Element, Map<string, string>>()
const translatedAttributes = ['placeholder', 'title', 'aria-label']

function translateTextNode(node: Text, locale: Locale) {
  const current = node.nodeValue ?? ''
  const knownSource = sourceText.get(node)
  if (!knownSource) {
    const candidate = translateUiText(current, locale)
    if (candidate === current && !/[\u3400-\u9fff]/.test(current)) return
    sourceText.set(node, current)
  }
  const source = sourceText.get(node) ?? current
  const target = translateUiText(source, locale)
  if (current !== target) node.nodeValue = target
}

function translateElement(element: Element, locale: Locale) {
  let attributes = sourceAttributes.get(element)
  if (!attributes) {
    attributes = new Map()
    sourceAttributes.set(element, attributes)
  }
  for (const name of translatedAttributes) {
    const current = element.getAttribute(name)
    if (!current) continue
    const previous = attributes.get(name)
    if (!previous) {
      const candidate = name === 'title' && /(?:中国|海宁|意大利|米兰).*(?:晴|云|雾|雨|雪|天气)/.test(current)
        ? translateWeatherLabel(current, locale)
        : translateUiText(current, locale)
      if (candidate === current && !/[\u3400-\u9fff]/.test(current)) continue
      attributes.set(name, current)
    }
    const source = attributes.get(name) ?? current
    const target = name === 'title' && /(?:中国|海宁|意大利|米兰).*(?:晴|云|雾|雨|雪|天气)/.test(source)
      ? translateWeatherLabel(source, locale)
      : translateUiText(source, locale)
    if (current !== target) element.setAttribute(name, target)
  }
}

function translateTree(root: HTMLElement, locale: Locale) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let node: Node | null = root
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement
      if (parent && !parent.closest('[data-native-i18n]') && !['SCRIPT', 'STYLE', 'TEXTAREA'].includes(parent.tagName)) translateTextNode(node as Text, locale)
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element
      if (!element.closest('[data-native-i18n]')) translateElement(element, locale)
    }
    node = walker.nextNode()
  }
}

export function LocalizedSurface({ locale, children }: { locale: Locale; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : locale === 'en' ? 'en-GB' : 'it-IT'
    let queued = false
    const apply = () => {
      queued = false
      observer.disconnect()
      translateTree(root, locale)
      observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: translatedAttributes })
    }
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') sourceText.set(mutation.target as Text, mutation.target.nodeValue ?? '')
        if (mutation.type === 'attributes' && mutation.target instanceof Element && mutation.attributeName) {
          let values = sourceAttributes.get(mutation.target)
          if (!values) {
            values = new Map()
            sourceAttributes.set(mutation.target, values)
          }
          const value = mutation.target.getAttribute(mutation.attributeName)
          if (value !== null) values.set(mutation.attributeName, value)
        }
      }
      if (queued) return
      queued = true
      queueMicrotask(apply)
    })
    apply()
    return () => observer.disconnect()
  }, [locale])

  return <div ref={rootRef} className="localization-root" data-locale={locale}>{children}</div>
}
